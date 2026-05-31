import { streamText, tool, stepCountIs } from "ai";
import { openai } from "@ai-sdk/openai";
import { z } from "zod";

export const dynamic = "force-dynamic";

const MAX_RETRIES = 2;
const RETRY_BACKOFF_MS = [1500, 3500];

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function retryDelay(prevAttemptIdx: number): number {
  return RETRY_BACKOFF_MS[Math.min(prevAttemptIdx, RETRY_BACKOFF_MS.length - 1)];
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: Error) => void;
}

function makeDeferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  promise.catch(() => {});
  return { promise, resolve, reject };
}

interface FilesSnapshot {
  [path: string]: string;
}

function buildFilesContext(files: FilesSnapshot): string {
  const entries = Object.entries(files).filter(([, v]) => v.length > 0);
  if (entries.length === 0) return "(no files yet)";
  return entries
    .map(([path]) => `- ${path}`)
    .join("\n");
}

interface StreamedWriter {
  path?: string;
  role?: string;
  spec?: string;
  depends_on?: string[];
}

// Parse all complete writer objects from the partial JSON of a streaming tool input.
function extractStreamedWriters(buffer: string): StreamedWriter[] {
  const arrTok = buffer.indexOf('"writers"');
  if (arrTok === -1) return [];
  let i = buffer.indexOf("[", arrTok);
  if (i === -1) return [];
  i++;

  const out: StreamedWriter[] = [];
  while (i < buffer.length) {
    while (i < buffer.length && /[\s,]/.test(buffer[i])) i++;
    if (i >= buffer.length) break;
    if (buffer[i] === "]") break;
    if (buffer[i] !== "{") break;

    const start = i;
    let depth = 0;
    let inString = false;
    let escape = false;
    let closed = false;
    while (i < buffer.length) {
      const ch = buffer[i];
      if (escape) {
        escape = false;
        i++;
        continue;
      }
      if (inString) {
        if (ch === "\\") escape = true;
        else if (ch === '"') inString = false;
        i++;
        continue;
      }
      if (ch === '"') {
        inString = true;
        i++;
        continue;
      }
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          i++;
          closed = true;
          break;
        }
      }
      i++;
    }
    if (!closed) break;

    try {
      const obj = JSON.parse(buffer.slice(start, i));
      if (obj && typeof obj.path === "string") {
        out.push(obj as StreamedWriter);
      }
    } catch {
      break;
    }
  }
  return out;
}

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

type SubAgentEventEmitter = (
  kind: "text_delta" | "error",
  payload: Record<string, unknown>,
) => void;

async function runFileWriterAgent(
  args: {
    path: string;
    role: string;
    fileSpec: string;
    projectSpec: string;
    fileList: string[];
    dependencies: Record<string, string>;
  },
  emit: SubAgentEventEmitter,
): Promise<string> {
  const depBlock =
    Object.keys(args.dependencies).length === 0
      ? "(none)"
      : Object.entries(args.dependencies)
          .map(([p, c]) => `--- FILE: ${p} ---\n${c}`)
          .join("\n\n");

  const systemPrompt = `You are a sub-agent assigned to write ONE file in a multi-file project.

PROJECT SPEC (the orchestrator's plan — your single source of truth for shared types, contracts, and conventions):
${args.projectSpec || "(empty)"}

ALL FILES IN THIS PROJECT:
${args.fileList.map((p) => `- ${p}`).join("\n") || "(just this one)"}

YOUR FILE: ${args.path}
YOUR ROLE: ${args.role || "(see spec)"}
YOUR SPEC: ${args.fileSpec}

DEPENDENCY FILES (already written, you may import from / depend on these):
${depBlock}

OUTPUT RULES (CRITICAL):
- Output ONLY the raw file contents. No markdown fences, no \`\`\`, no commentary, no preamble, no "Here is the file:".
- The first character of your output is the first character of the file. The last character is the last character of the file.
- Follow the project spec exactly: types, function signatures, exported names, file paths it expects you to use.
- If the file is a config/JSON/yaml/text file, still output ONLY that content.
- Do NOT include the file path or any heading.
- If you genuinely cannot write the file, output exactly: SUBAGENT_FAIL: <one-line reason>`;

  let finalText = "";

  const result = streamText({
    model: openai("gpt-5.4"),
    system: systemPrompt,
    prompt: `Write the complete contents of ${args.path} now.`,
    stopWhen: stepCountIs(2),
  });

  for await (const event of result.fullStream) {
    switch (event.type) {
      case "text-delta":
        finalText += event.text;
        emit("text_delta", { text: event.text });
        break;
      case "error":
        emit("error", { message: String(event.error) });
        break;
    }
  }

  return finalText;
}

function stripCodeFences(s: string): string {
  const t = s.trim();
  const fenceMatch = t.match(/^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n```$/);
  if (fenceMatch) return fenceMatch[1];
  return s;
}

export async function POST(req: Request) {
  const body = await req.json();
  const messages: ChatMessage[] =
    Array.isArray(body.messages) && body.messages.length > 0
      ? body.messages
      : body.prompt
        ? [{ role: "user", content: String(body.prompt) }]
        : [];
  const initialFiles: FilesSnapshot = body.files || {};
  let scratchpad: string = typeof body.scratchpad === "string" ? body.scratchpad : "";
  const encoder = new TextEncoder();

  // Live, mutable file map updated as sub-agents settle.
  const liveFiles: Record<string, string> = { ...initialFiles };
  const filesContext = buildFilesContext(initialFiles);

  // Per-file Deferred for cross-file dependencies.
  const pending = new Map<string, Deferred<string>>();
  for (const [path, content] of Object.entries(liveFiles)) {
    const d = makeDeferred<string>();
    d.resolve(content);
    pending.set(path, d);
  }

  function ensurePending(path: string): Deferred<string> {
    let d = pending.get(path);
    if (!d) {
      d = makeDeferred<string>();
      pending.set(path, d);
    }
    return d;
  }

  function settle(path: string, content: string) {
    liveFiles[path] = content;
    ensurePending(path).resolve(content);
  }

  function failFile(path: string, err: string) {
    ensurePending(path).reject(new Error(err));
  }

  async function awaitFiles(paths: string[], timeoutMs = 180_000): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    await Promise.all(
      paths.map(async (p) => {
        const d = ensurePending(p);
        out[p] = await Promise.race([
          d.promise,
          new Promise<string>((_, rej) =>
            setTimeout(() => rej(new Error(`timeout waiting for file ${p}`)), timeoutMs),
          ),
        ]);
      }),
    );
    return out;
  }

  const systemPrompt = `You are an orchestrator agent for a multi-file coding project. The user describes what they want built, and you produce a complete, working multi-file project by:

1. Drafting a SPEC into the scratchpad (file list, key types/interfaces, function signatures, module contracts, conventions).
2. Dispatching parallel sub-agents (one per file) that each write ONE file following the spec.

PROJECT STATE PROTOCOL:
- The user message ends with a <current_files>…</current_files> block listing every existing file. Treat that as the source of truth for what already exists.
- Files not in that block do not exist yet.

SCRATCHPAD = THE SPEC:
- Use scratchpad_write FIRST to draft the project spec. The scratchpad is visible to every sub-agent and is their single source of truth for shared types, contracts, file paths, and conventions.
- A good spec includes: tech stack/runtime, file tree (paths), per-file role, key exported types/interfaces with full signatures, key function signatures, naming conventions, error/return conventions, anything two files need to agree on.
- The scratchpad persists across turns — refine it as the user iterates.

TOOLS:
- scratchpad_write — set/append/clear the spec. ALWAYS call this BEFORE dispatch_writers on a fresh project. Sub-agents see this verbatim.
- write_files — write known/literal files yourself (package.json, tsconfig.json, configs, .gitignore, tiny known stubs). Use this for content YOU already know fully.
- dispatch_writers — spawn parallel sub-agents, one per file. Each entry is { path, role, spec, depends_on? }. Each sub-agent gets the full project spec + its assigned slice + the contents of any dependency files (after waiting for them).

RULES:
- For a fresh project: (1) scratchpad_write the spec, (2) write_files for trivial known files, (3) dispatch_writers for the substantial files. You may call write_files and dispatch_writers in PARALLEL in the same response.
- A sub-agent only sees: the project spec (scratchpad), the file list, its path, its role, its spec, and its dependency contents. So put EVERYTHING two files need to agree on into the SCRATCHPAD spec, not into a single file's role.
- Use depends_on for files that need to import from / read another file's resolved content. Example: src/index.ts depends_on ["src/lib/foo.ts","src/lib/bar.ts"] — its sub-agent waits, then sees their contents.
- For modifications to an existing project, dispatch_writers can target existing paths (it overwrites) or new paths (it creates).
- Keep file paths consistent: all sub-agents and write_files should use the SAME paths the spec declared.
- After dispatching, give a brief one-line summary.`;

  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      function send(event: string, data: unknown) {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
          );
        } catch {
          closed = true;
        }
      }

      const emittedPending = new Set<string>();
      function emitFilePendingOnce(path: string, role: string, spec: string): void {
        if (emittedPending.has(path)) return;
        emittedPending.add(path);
        ensurePending(path);
        send("file_pending", { path, role, spec });
        send("subagent_event", { path, kind: "start", role, spec });
      }

      interface WriterJob {
        path: string;
        role: string;
        spec: string;
        depends_on?: string[];
      }
      interface WriterResult {
        ok: boolean;
        path: string;
        content?: string;
        error?: string;
      }
      const writerJobs = new Map<string, Promise<WriterResult>>();

      async function runWriterJob(w: WriterJob): Promise<WriterResult> {
        let depContents: Record<string, string> = {};
        try {
          if (w.depends_on?.length) {
            depContents = await awaitFiles(w.depends_on);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          failFile(w.path, msg);
          send("file_error", { path: w.path, message: msg });
          send("subagent_event", { path: w.path, kind: "error", message: msg });
          return { ok: false, path: w.path, error: msg };
        }

        let lastError = "";

        for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
          if (attempt > 1) {
            send("file_retrying", {
              path: w.path,
              attempt,
              max: MAX_RETRIES + 1,
              message: lastError,
            });
            send("subagent_event", {
              path: w.path,
              kind: "retry",
              attempt,
              max: MAX_RETRIES + 1,
              message: lastError,
            });
            await sleep(retryDelay(attempt - 2));
          }

          // Tell the client this file is now actively streaming so the editor
          // can clear its current buffer and append text deltas.
          send("file_stream_start", { path: w.path });
          send("subagent_event", { path: w.path, kind: "stream_start" });

          try {
            const text = await runFileWriterAgent(
              {
                path: w.path,
                role: w.role,
                fileSpec: w.spec,
                projectSpec: scratchpad,
                fileList: Object.keys({ ...liveFiles, [w.path]: "" }),
                dependencies: depContents,
              },
              (kind, payload) => {
                if (kind === "text_delta") {
                  send("file_delta", { path: w.path, text: payload.text });
                  send("subagent_event", { path: w.path, kind: "text_delta", text: payload.text });
                } else if (kind === "error") {
                  send("subagent_event", { path: w.path, kind: "error", message: payload.message });
                }
              },
            );

            if (text.trim().startsWith("SUBAGENT_FAIL")) {
              lastError =
                text.trim().replace(/^SUBAGENT_FAIL[:\s]*/, "").trim() ||
                "Sub-agent declined to write the file.";
              continue;
            }
            if (!text.trim()) {
              lastError = "Sub-agent returned an empty file.";
              continue;
            }

            const cleaned = stripCodeFences(text);
            settle(w.path, cleaned);
            send("file_done", { path: w.path, content: cleaned });
            send("subagent_event", { path: w.path, kind: "done" });
            return { ok: true, path: w.path, content: cleaned };
          } catch (err) {
            lastError = err instanceof Error ? err.message : String(err);
          }
        }

        failFile(w.path, lastError);
        send("file_error", { path: w.path, message: lastError });
        send("subagent_event", { path: w.path, kind: "error", message: lastError });
        return { ok: false, path: w.path, error: lastError };
      }

      function dispatchWriter(w: WriterJob): Promise<WriterResult> {
        let job = writerJobs.get(w.path);
        if (!job) {
          job = runWriterJob(w);
          writerJobs.set(w.path, job);
        }
        return job;
      }

      try {
        const lastUserIdx = (() => {
          for (let i = messages.length - 1; i >= 0; i--) {
            if (messages[i].role === "user") return i;
          }
          return -1;
        })();

        const aiMessages = messages.map((m, i) => {
          if (i === lastUserIdx) {
            const padBlock = `<scratchpad>\n${scratchpad || "(empty)"}\n</scratchpad>`;
            return {
              role: m.role,
              content: `${m.content}\n\n<current_files>\n${filesContext}\n</current_files>\n\n${padBlock}`,
            };
          }
          return { role: m.role, content: m.content };
        });

        const inputBuffers = new Map<string, { text: string; toolName: string }>();

        const result = streamText({
          model: openai("gpt-5.4"),
          system: systemPrompt,
          messages: aiMessages,
          stopWhen: stepCountIs(6),
          providerOptions: {
            openai: { parallelToolCalls: true },
          },
          tools: {
            scratchpad_write: tool({
              description:
                "Write the project SPEC to the scratchpad. The scratchpad is visible to every sub-agent and is their source of truth for shared types/contracts/conventions. Use 'set' to replace the entire spec, 'append' to add to it, or 'clear'.",
              inputSchema: z.object({
                action: z.enum(["set", "append", "clear"]),
                content: z.string().optional(),
              }),
              execute: async ({ action, content }) => {
                if (action === "clear") scratchpad = "";
                else if (action === "set") scratchpad = content ?? "";
                else if (action === "append") {
                  const sep = scratchpad && content ? "\n\n" : "";
                  scratchpad = `${scratchpad}${sep}${content ?? ""}`;
                }
                send("scratchpad_update", { content: scratchpad });
                return `Scratchpad ${action}: now ${scratchpad.length} chars.`;
              },
            }),

            write_files: tool({
              description:
                "Write known/literal files yourself (package.json, configs, tiny stubs whose content you already know fully). For substantive files, prefer dispatch_writers.",
              inputSchema: z.object({
                files: z.array(
                  z.object({
                    path: z.string().describe("Project-relative path like 'src/index.ts'."),
                    content: z.string().describe("Full file content."),
                  }),
                ),
              }),
              execute: async ({ files }) => {
                for (const f of files) {
                  send("file_pending", { path: f.path, role: "(literal)", spec: "" });
                  emittedPending.add(f.path);
                  send("file_stream_start", { path: f.path });
                  send("file_delta", { path: f.path, text: f.content });
                  settle(f.path, f.content);
                  send("file_done", { path: f.path, content: f.content });
                  send("subagent_event", { path: f.path, kind: "literal" });
                }
                return `Wrote ${files.length} file${files.length === 1 ? "" : "s"}.`;
              },
            }),

            dispatch_writers: tool({
              description:
                "Spawn parallel sub-agents, one per file. Each sub-agent writes ONE file following the project spec (scratchpad). Use depends_on for files that need another file's content as input.",
              inputSchema: z.object({
                writers: z.array(
                  z.object({
                    path: z.string().describe("Project-relative path of the file to write."),
                    role: z
                      .string()
                      .describe(
                        "Short label of the file's role in the project (e.g. 'http server', 'auth utils', 'react root component').",
                      ),
                    spec: z
                      .string()
                      .describe(
                        "Full per-file spec: what to export, what to import, exact signatures, edge cases, anything specific to this file. The scratchpad has the cross-file spec; this is the file-specific slice.",
                      ),
                    depends_on: z
                      .array(z.string())
                      .optional()
                      .describe(
                        "Project-relative paths of files this writer must wait on. The sub-agent will receive their final contents in its prompt.",
                      ),
                  }),
                ),
              }),
              execute: async ({ writers }) => {
                for (const w of writers) {
                  emitFilePendingOnce(w.path, w.role, w.spec);
                }

                const results = await Promise.all(
                  writers.map((w) =>
                    dispatchWriter({
                      path: w.path,
                      role: w.role,
                      spec: w.spec,
                      depends_on: w.depends_on,
                    }),
                  ),
                );

                const okCount = results.filter((r) => r.ok).length;
                const failed = results.length - okCount;
                if (failed === 0) return `Wrote ${okCount} file${okCount === 1 ? "" : "s"}.`;
                const failures = results
                  .filter((r) => !r.ok)
                  .map((r) => `${r.path}: ${r.error ?? "unknown"}`)
                  .join("; ");
                return `Wrote ${okCount}/${results.length} files. Failures: ${failures}`;
              },
            }),
          },
        });

        for await (const event of result.fullStream) {
          switch (event.type) {
            case "text-delta":
              send("text_delta", { text: event.text });
              break;
            case "tool-input-start":
              inputBuffers.set(event.id, { text: "", toolName: event.toolName });
              send("tool_call_start", {
                toolCallId: event.id,
                toolName: event.toolName,
              });
              break;
            case "tool-input-delta": {
              const buf = inputBuffers.get(event.id);
              if (!buf) break;
              buf.text += event.delta;
              if (buf.toolName === "dispatch_writers") {
                const writers = extractStreamedWriters(buf.text);
                for (const w of writers) {
                  if (typeof w.path !== "string") continue;
                  emitFilePendingOnce(w.path, w.role ?? "", w.spec ?? "");
                  // Eagerly start the sub-agent the moment its entry parses.
                  dispatchWriter({
                    path: w.path,
                    role: w.role ?? "",
                    spec: w.spec ?? "",
                    depends_on: w.depends_on,
                  });
                }
              }
              break;
            }
            case "tool-input-end":
              inputBuffers.delete(event.id);
              break;
            case "tool-call":
              send("tool_call", {
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                input: event.input,
              });
              break;
            case "tool-result":
              send("tool_result", {
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                output: event.output,
              });
              break;
            case "error":
              send("error", { message: String(event.error) });
              break;
            case "finish":
              send("done", {});
              break;
          }
        }
      } catch (err) {
        send("error", { message: err instanceof Error ? err.message : String(err) });
      } finally {
        closed = true;
        try {
          controller.close();
        } catch {}
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Content-Encoding": "identity",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
