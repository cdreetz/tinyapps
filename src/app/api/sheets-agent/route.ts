import { streamText, tool, stepCountIs } from "ai";
import { openai } from "@ai-sdk/openai";
import { z } from "zod";
import Exa from "exa-js";
import { Sandbox } from "@e2b/code-interpreter";

export const dynamic = "force-dynamic";

let _exa: Exa | null = null;
function getExa(): Exa {
  if (!_exa) _exa = new Exa(process.env.EXA_API_KEY);
  return _exa;
}

function buildPythonPreamble(addrSheet: Record<string, string>): string {
  const sheetJson = JSON.stringify(addrSheet);
  return `# --- injected sheet helpers ---
import json as _json
sheet = _json.loads(${JSON.stringify(sheetJson)})
def cell(addr):
    return sheet.get(addr.upper(), "")
# --- user code below ---
`;
}

function rcKeyToAddr(key: string): string {
  const [r, c] = key.split(":");
  return `${String.fromCharCode(65 + parseInt(c))}${parseInt(r) + 1}`;
}

const MAX_RETRIES = 3;
const RETRY_BACKOFF_MS = [2000, 5000];

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function retryDelay(prevAttemptIdx: number): number {
  return RETRY_BACKOFF_MS[Math.min(prevAttemptIdx, RETRY_BACKOFF_MS.length - 1)];
}

interface StreamedQuery {
  row: number;
  col: string;
  query?: string;
  code?: string;
  description?: string;
  depends_on?: string[];
  unique_in_column?: boolean;
}

// Parse all complete query objects from the partial JSON of a streaming tool input.
// Looks for `"queries": [ {...}, {...}, ... ]` and returns every fully-closed `{...}` object.
// Incomplete trailing objects (still streaming) are ignored.
function extractStreamedQueries(buffer: string): StreamedQuery[] {
  const arrTok = buffer.indexOf('"queries"');
  if (arrTok === -1) return [];
  let i = buffer.indexOf("[", arrTok);
  if (i === -1) return [];
  i++;

  const out: StreamedQuery[] = [];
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
      if (
        obj &&
        typeof obj.row === "number" &&
        typeof obj.col === "string"
      ) {
        out.push(obj as StreamedQuery);
      }
    } catch {
      break;
    }
  }
  return out;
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
  // Attach a noop handler so rejections without an explicit awaiter don't
  // surface as unhandledRejection. Code that does `await d.promise` still
  // receives the rejection through its own handler.
  promise.catch(() => {});
  return { promise, resolve, reject };
}

interface SheetSnapshot {
  [key: string]: string;
}

function buildSheetContext(sheet: SheetSnapshot): string {
  const entries = Object.entries(sheet);
  if (entries.length === 0) return "(empty spreadsheet)";

  return entries
    .map(([key, val]) => {
      const [r, c] = key.split(":");
      const colLetter = String.fromCharCode(65 + parseInt(c));
      return `${colLetter}${parseInt(r) + 1}: ${val}`;
    })
    .join("\n");
}

type SubAgentEventEmitter = (
  kind: "tool_call" | "tool_result" | "text_delta" | "error",
  payload: Record<string, unknown>,
) => void;

async function runSearchAgent(
  query: string,
  emit: SubAgentEventEmitter,
): Promise<string> {
  let finalText = "";

  const result = streamText({
    model: openai("gpt-5.4"),
    system: `You are a search sub-agent. You fill exactly ONE spreadsheet cell with a real answer found via the web.

YOU HAVE THREE TOOLS — USE THEM AGGRESSIVELY:
- exa_search(query): Returns top 5 results with ~4000-char text snippets. Start here.
- exa_get_contents(url): Fetches the FULL text of a specific URL (up to ~20000 chars). USE THIS when search snippets contain only authors/headers and you need the actual content of a paper, article, dataset card, or page.
- exa_answer(query): Asks Exa to do search+crawl+synthesize and return one answer. Good for direct factual questions.

WORKFLOW:
1. Try exa_answer first for direct factual questions.
2. If that's insufficient or wrong, exa_search to find candidate sources.
3. If snippets aren't enough, exa_get_contents on the most promising URL to read the full content.
4. Iterate. You have up to 8 steps.
5. Once you have the value, output it as plain text.

OUTPUT RULES (CRITICAL):
- You MUST end with a final text answer. NEVER end with only tool calls.
- Output the cell value as plain text — for short fields, one value (a name, ticker, number, percentage). For longer prose fields (like "a sample exam question"), output the full text the user wants in the cell.
- Do NOT include "Answer:" prefixes, quotation marks around the value, citations, or your own explanations.
- DO NOT GIVE UP. If first searches fail, refine the query, try alternative phrasings, or fetch contents directly. The user is depending on you to find the answer.
- DO NOT output "N/A", "Unknown", "Not available", or other placeholder strings. If after a thorough search (multiple queries + content fetches) the answer genuinely cannot be found, output ONLY the literal token: SUBAGENT_FAIL  followed by a short reason. The system will surface this as an error so the user knows to clarify.`,
    prompt: query,
    stopWhen: stepCountIs(8),
    tools: {
      exa_search: tool({
        description:
          "Search the web via Exa. Returns top 5 results with titles, URLs, and ~4000-char content snippets.",
        inputSchema: z.object({
          query: z.string().describe("Specific search query."),
        }),
        execute: async ({ query }) => {
          const r = await getExa().searchAndContents(query, {
            numResults: 5,
            text: { maxCharacters: 4000 },
          });
          return r.results.map((item) => ({
            title: item.title,
            url: item.url,
            text: item.text,
          }));
        },
      }),
      exa_get_contents: tool({
        description:
          "Fetch the full text content of a specific URL. Use this when exa_search snippets aren't enough — to read a paper, article, dataset card, or page in full.",
        inputSchema: z.object({
          url: z.string().describe("The URL to fetch."),
        }),
        execute: async ({ url }) => {
          const r = await getExa().getContents([url], {
            text: { maxCharacters: 20000 },
          });
          return r.results.map((item) => ({
            title: item.title,
            url: item.url,
            text: item.text,
          }));
        },
      }),
      exa_answer: tool({
        description:
          "Ask Exa to research and synthesize an answer to a specific question. Returns a short answer plus citation URLs. Good for direct factual queries.",
        inputSchema: z.object({
          query: z.string().describe("The question to answer."),
        }),
        execute: async ({ query }) => {
          const r = await getExa().answer(query);
          return {
            answer: typeof r.answer === "string" ? r.answer : JSON.stringify(r.answer),
            citations: (r.citations ?? []).slice(0, 5).map((c) => ({
              title: c.title,
              url: c.url,
            })),
          };
        },
      }),
    },
  });

  for await (const event of result.fullStream) {
    switch (event.type) {
      case "tool-call":
        emit("tool_call", {
          tool: event.toolName,
          input: event.input,
        });
        break;
      case "tool-result":
        emit("tool_result", {
          tool: event.toolName,
          output: event.output,
        });
        break;
      case "text-delta":
        finalText += event.text;
        emit("text_delta", { text: event.text });
        break;
      case "error":
        emit("error", { message: String(event.error) });
        break;
    }
  }

  return finalText.trim();
}

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export async function POST(req: Request) {
  const body = await req.json();
  const messages: ChatMessage[] = Array.isArray(body.messages) && body.messages.length > 0
    ? body.messages
    : body.prompt
      ? [{ role: "user", content: String(body.prompt) }]
      : [];
  const sheet = body.sheet;
  const initialSheet: SheetSnapshot = sheet || {};
  const sheetContext = buildSheetContext(initialSheet);
  let scratchpad: string = typeof body.scratchpad === "string" ? body.scratchpad : "";
  const encoder = new TextEncoder();

  // Mutable address-keyed sheet that tracks writes across steps within this request.
  const liveSheet: Record<string, string> = {};
  for (const [k, v] of Object.entries(initialSheet)) {
    liveSheet[rcKeyToAddr(k)] = v;
  }

  function normalizeForUniqueness(s: string): string {
    return s.trim().toLowerCase();
  }

  // Returns the live values currently in `col`, excluding the cell at `excludeAddr`.
  function collectColumnValues(col: string, excludeAddr: string): string[] {
    const C = col.toUpperCase();
    const values: string[] = [];
    for (const [addr, val] of Object.entries(liveSheet)) {
      if (addr === excludeAddr) continue;
      if (!val) continue;
      const m = addr.match(/^([A-Z]+)(\d+)$/);
      if (!m) continue;
      if (m[1] === C) values.push(val);
    }
    return values;
  }

  // Per-column FIFO mutex so check-and-settle for unique cells is atomic.
  // Without this, two sub-agents in the same column finishing at the same instant
  // could both pass their "is duplicate?" check before either settles.
  const columnLocks = new Map<string, Promise<void>>();
  async function withColumnLock<T>(col: string, fn: () => Promise<T>): Promise<T> {
    const C = col.toUpperCase();
    const prev = columnLocks.get(C) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((r) => {
      release = r;
    });
    columnLocks.set(C, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  // Cross-cell waiting: any cell can be awaited via its pending Deferred.
  // Pre-existing cells are pre-resolved with their initial value.
  const pending = new Map<string, Deferred<string>>();
  for (const [addr, val] of Object.entries(liveSheet)) {
    const d = makeDeferred<string>();
    d.resolve(val);
    pending.set(addr, d);
  }

  function ensurePending(addr: string): Deferred<string> {
    const A = addr.toUpperCase();
    let d = pending.get(A);
    if (!d) {
      d = makeDeferred<string>();
      pending.set(A, d);
    }
    return d;
  }

  function settle(addr: string, value: string) {
    const A = addr.toUpperCase();
    liveSheet[A] = value;
    ensurePending(A).resolve(value);
  }

  function failCell(addr: string, err: string) {
    ensurePending(addr).reject(new Error(err));
  }

  async function awaitCells(addrs: string[], timeoutMs = 120_000): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    await Promise.all(
      addrs.map(async (raw) => {
        const A = raw.toUpperCase();
        const d = ensurePending(A);
        out[A] = await Promise.race([
          d.promise,
          new Promise<string>((_, rej) =>
            setTimeout(() => rej(new Error(`timeout waiting for cell ${A}`)), timeoutMs),
          ),
        ]);
      }),
    );
    return out;
  }

  async function substituteRefs(text: string): Promise<string> {
    const refs = Array.from(
      new Set(Array.from(text.matchAll(/\{\{([A-Za-z]+\d+)\}\}/g), (m) => m[1].toUpperCase())),
    );
    if (refs.length === 0) return text;
    const values = await awaitCells(refs);
    return text.replace(/\{\{([A-Za-z]+\d+)\}\}/g, (_, addr) => values[addr.toUpperCase()] ?? "");
  }

  const systemPrompt = `You are a spreadsheet assistant. The user will ask you to populate, modify, or analyze data in their spreadsheet.

SHEET STATE PROTOCOL:
- Every user message ends with a <current_sheet>…</current_sheet> block that lists every non-empty cell as "<addr>: <value>" (e.g. "A1: Name").
- That block is the SINGLE SOURCE OF TRUTH for what is currently in the sheet. Trust it over your own memory of past tool calls — your prior write_cells / dispatch_* calls are NOT in your context, only their effect on the sheet is.
- Cell addresses you don't see in the block are EMPTY.

SCRATCHPAD:
- You have a free-form scratchpad — a text buffer that is NOT part of the spreadsheet. Use it for: planning, drafting, research notes, intermediate findings, anything you need to think with before committing to cells.
- The CURRENT scratchpad contents are appended to every user message inside <scratchpad>…</scratchpad>. It persists across turns. It is visible to the user.
- When the user asks you to "first understand X, then fill the sheet with Y" — write your understanding of X to the scratchpad first, then use what you wrote to drive write_cells / dispatch_search / dispatch_python. Do NOT use cells as a temporary research surface that you later overwrite.

TOOLS:
- scratchpad_write — write/append/clear the scratchpad. Use it BEFORE filling cells when you need to plan or capture research findings.
- scratchpad_research — run one or more web research queries (Exa answer) and append synthesized results to the scratchpad. Use this to gather context that should NOT go into a cell.
- write_cells — for values YOU ALREADY KNOW. Headers, labels, content the user gave you, or values you derived from scratchpad notes.
- dispatch_search — for cells whose values require WEB SEARCH (current prices, real-world facts, news, public data). Each entry becomes ONE independent search sub-agent that fills ONE cell.
- dispatch_python — for cells whose values come from COMPUTATION (math, string manipulation, derivations from other cells, generated data). Each entry contains Python code that runs in a sandbox; the LAST line printed to stdout becomes the cell value.

RULES:
- Rows are 1-based. Columns are letters A-Z.
- When the user asks for real-world data, USE THE TOOLS. Do NOT ask the user to provide the data themselves if a source has been mentioned or implied — go find it.
- When the user pushes back ("keep trying", "find them yourself", "the cells are empty", expletives, etc.) it means: re-dispatch with refined queries. Do NOT respond with another clarifying question.
- Treat existing "N/A" or empty cells in the sheet as FAILURES TO FIX — re-dispatch with stronger queries until they have real values or a clear error reason.
- You may call any combination of write_cells, dispatch_search, and dispatch_python in the SAME response (and in parallel).
- Each dispatch_search query must be SELF-CONTAINED — the sub-agent only sees the query string. Bad: "the next one". Good: "the #2 best-performing S&P 500 stock on 2026-05-01 by % change".
- For coupled fields about the same entity (e.g. name + ticker + change for "the #N stock"), make every search query specify the SAME entity description verbatim.

UNIQUENESS (avoid duplicate parallel results):
- When generating multiple cells in the same column where the values must all be DIFFERENT (e.g., 20 distinct lead companies in column A, 10 unique book titles in column B, every row in a "name" column), set \`unique_in_column: true\` on each of those queries.
- The system serializes the final check-and-settle per column: as a sub-agent finishes, it acquires a column lock, compares its value (case-insensitive) against everything already settled in that column, and if it's a duplicate, the cell is auto-retried with an avoid-list appended to the original query. The avoid-list grows as more cells settle, so retries converge.
- ALWAYS use this when the user asks for "different" / "unique" / "distinct" items per cell, or when the natural reading is "one row per [thing]". Skip it when duplicates are expected or fine (e.g. a status column where many cells legitimately share the same value).
- Each dispatch_python code snippet runs in a Python sandbox with these injected helpers:
    * sheet — a dict mapping cell address strings ("A1", "B2", …) to current cell raw values (all strings).
    * cell(addr) — convenience accessor for sheet[addr.upper()].
  Your code MUST end by printing exactly the value to put in the cell (the LAST printed line is captured).

PYTHON DISCIPLINE (HARD RULES):
- The Python sandbox is FULLY CAPABLE. It has internet access. It can hit any HTTP API. It can install any pip package (numpy, sympy, pandas, requests, openai, anthropic, beautifulsoup4, sqlglot, …). Use it for real work.
- Use dispatch_python for: math/simulation/stats, parsing/regex/string ops, library-backed analysis, web requests via \`requests\`, calling LLM APIs (OpenAI, Anthropic), hitting Exa's REST endpoints directly, web scraping, anything you want.
- The following env vars are pre-set in os.environ for your code to use:
    * EXA_API_KEY  — for direct calls to https://api.exa.ai (e.g. /search, /answer, /contents)
    * OPENAI_API_KEY  — for the OpenAI Python SDK or direct REST
    * ANTHROPIC_API_KEY  — for the Anthropic Python SDK or direct REST
  Example: \`import os, requests; r = requests.post("https://api.exa.ai/answer", headers={"x-api-key": os.environ["EXA_API_KEY"], "content-type": "application/json"}, json={"query": "..."}); print(r.json()["answer"])\`
- Do NOT write apologetic placeholders like "Python cannot solve this", "I cannot do this without external knowledge", or any meta-commentary as the cell value. The cell value must be a real computed/retrieved result.
- Do NOT echo back the input question or partially print the prompt. Produce an actual answer.
- If after a real attempt you genuinely cannot compute/retrieve the answer, the LAST printed line MUST be exactly:  SUBAGENT_FAIL: <one-line reason>  — the system surfaces that as a cell error rather than dumping it into the sheet.
- Need a library? Add it to the per-query \`packages: ["requests","openai",...]\` array. The sandbox pip-installs before running your code. Common useful ones: requests, openai, anthropic, beautifulsoup4, lxml, sympy, numpy, pandas.

WHEN TO PICK SEARCH vs PYTHON FOR A LOOKUP:
- dispatch_search: simple "find a fact" queries — fast, opinionated, sub-agent does the digging for you.
- dispatch_python: when you want CONTROL — multi-step API workflows, LLM-driven reasoning loops, scraping a specific page, post-processing JSON, comparing multiple sources, calling a specific endpoint.
- Both are valid. Don't refuse python just because the question requires the web.

CROSS-CELL DEPENDENCIES (CRITICAL — this is how you coordinate cells in a single response):
- dispatch_search queries support {{A2}}-style references. At execute time, {{A2}} is REPLACED with the actual value of A2, AFTER waiting for A2 to be filled.
- dispatch_search and dispatch_python entries also accept an optional \`depends_on: ["A2", "B5"]\` array — execution waits for those cells to be filled first.
- This means: in ONE assistant turn, you can dispatch all of A2/B2/C2 in parallel. A2 has no deps. B2's query says "Solve: {{A2}}". C2 has \`depends_on: ["A2"]\` and code that reads cell("A2"). The system handles the ordering automatically.
- USE THIS PATTERN whenever cells in a row share an entity. NEVER ask the search sub-agent to "solve THE problem" without telling it WHICH problem — use {{A2}} so the actual problem text is substituted.
- For multi-row tables (e.g. 3 different HLE problems in A2/A3/A4), make each A-cell query DISTINCT (e.g. "first chemistry problem from HLE", "first literature problem from HLE", "first math problem from HLE") so they don't return duplicates. Example:
    \`\`\`
    nums = [float(cell(f"A{i}")) for i in range(2, 11) if cell(f"A{i}")]
    print(round(sum(nums) / len(nums), 2))
    \`\`\`
  Use Python for: arithmetic, sums/averages, string manipulation, ranges, factorials, dates, regex — anything deterministic.
- After tool calls run, give a brief one-line summary of what you did.`;

  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      function send(event: string, data: unknown) {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          );
        } catch {
          closed = true;
        }
      }

      // Per-request dedupe so streaming and the execute pre-pass don't double-emit.
      const emittedPending = new Set<string>();
      function emitCellPendingOnce(
        row: number,
        col: string,
        query: string,
      ): void {
        const key = `${col.toUpperCase()}${row}`;
        if (emittedPending.has(key)) return;
        emittedPending.add(key);
        ensurePending(key);
        send("cell_pending", { row, col, query });
        send("subagent_event", { row, col, kind: "start", query });
      }

      // Per tool-call partial-input buffer. Updated on every tool-input-delta;
      // each new fully-closed query object is emitted as cell_pending AND its
      // sub-agent is kicked off immediately (before the model finishes the tool call).
      const inputBuffers = new Map<string, { text: string; toolName: string }>();

      // In-flight search jobs keyed by cell address. Both streaming and the
      // execute pre-pass go through dispatchSearchQuery, which is idempotent —
      // whichever side gets there first owns the work; the other awaits.
      interface SearchQ {
        row: number;
        col: string;
        query: string;
        depends_on?: string[];
        unique_in_column?: boolean;
      }
      interface SearchResult {
        ok: boolean;
        value?: string;
        error?: string;
      }
      const searchJobs = new Map<string, Promise<SearchResult>>();

      async function runSearchQuery(q: SearchQ): Promise<SearchResult> {
        const addr = `${q.col.toUpperCase()}${q.row}`;

        try {
          if (q.depends_on?.length) await awaitCells(q.depends_on);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          failCell(addr, msg);
          send("cell_error", { row: q.row, col: q.col, message: msg });
          send("subagent_event", { row: q.row, col: q.col, kind: "error", message: msg });
          return { ok: false, error: msg };
        }

        let lastError = "";
        let value = "";
        let ok = false;

        for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
          if (attempt > 1) {
            send("cell_retrying", {
              row: q.row,
              col: q.col,
              attempt,
              max: MAX_RETRIES,
              message: lastError,
            });
            send("subagent_event", {
              row: q.row,
              col: q.col,
              kind: "retry",
              attempt,
              max: MAX_RETRIES,
              message: lastError,
            });
            await sleep(retryDelay(attempt - 2));
          }

          try {
            const resolvedQuery = await substituteRefs(q.query);

            // For unique cells, append the current avoid-list to the prompt so the
            // sub-agent doesn't hand us back something already settled in the column.
            let effectiveQuery = resolvedQuery;
            if (q.unique_in_column) {
              const avoid = collectColumnValues(q.col, addr);
              if (avoid.length > 0) {
                const previewed = avoid.slice(0, 40);
                effectiveQuery = `${resolvedQuery}\n\nIMPORTANT: Your answer MUST be UNIQUE within column ${q.col}. Do NOT return any of these values that have already been used: ${previewed.map((v) => JSON.stringify(v)).join(", ")}${avoid.length > previewed.length ? `, …(${avoid.length - previewed.length} more)` : ""}. Pick a DISTINCT answer.`;
              }
            }

            const result = await runSearchAgent(effectiveQuery, (kind, payload) => {
              send("subagent_event", {
                row: q.row,
                col: q.col,
                kind,
                ...payload,
              });
            });

            if (result.startsWith("SUBAGENT_FAIL")) {
              lastError =
                result.replace(/^SUBAGENT_FAIL[:\s]*/, "").trim() ||
                "Sub-agent could not find an answer.";
              continue;
            }
            if (!result) {
              lastError = "Sub-agent returned an empty value.";
              continue;
            }

            // Atomic check-and-settle for unique cells. If a parallel sub-agent
            // already settled this exact value, treat as a retry-able failure
            // (the next attempt's avoid-list will include it).
            if (q.unique_in_column) {
              const settled = await withColumnLock(q.col, async () => {
                const others = collectColumnValues(q.col, addr);
                const norm = normalizeForUniqueness(result);
                if (others.some((v) => normalizeForUniqueness(v) === norm)) {
                  return false;
                }
                settle(addr, result);
                return true;
              });
              if (!settled) {
                lastError = `Duplicate of "${result}" — already settled in column ${q.col}.`;
                continue;
              }
            } else {
              settle(addr, result);
            }

            value = result;
            ok = true;
            break;
          } catch (err) {
            lastError = err instanceof Error ? err.message : String(err);
          }
        }

        if (ok) {
          send("cell_result", { row: q.row, col: q.col, value });
          send("subagent_event", { row: q.row, col: q.col, kind: "done", value });
          return { ok: true, value };
        }

        failCell(addr, lastError);
        send("cell_error", { row: q.row, col: q.col, message: lastError });
        send("subagent_event", { row: q.row, col: q.col, kind: "error", message: lastError });
        return { ok: false, error: lastError };
      }

      function dispatchSearchQuery(q: SearchQ): Promise<SearchResult> {
        const addr = `${q.col.toUpperCase()}${q.row}`;
        let job = searchJobs.get(addr);
        if (!job) {
          job = runSearchQuery(q);
          searchJobs.set(addr, job);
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
              content: `${m.content}\n\n<current_sheet>\n${sheetContext}\n</current_sheet>\n\n${padBlock}`,
            };
          }
          return { role: m.role, content: m.content };
        });

        const result = streamText({
          model: openai("gpt-5.4"),
          system: systemPrompt,
          messages: aiMessages,
          stopWhen: stepCountIs(8),
          providerOptions: {
            openai: { parallelToolCalls: true },
          },
          tools: {
            scratchpad_write: tool({
              description:
                "Write notes/plans/draft data to the scratchpad. The scratchpad is a free-form text buffer separate from the spreadsheet — use it to think before committing to cells.",
              inputSchema: z.object({
                action: z
                  .enum(["set", "append", "clear"])
                  .describe(
                    "set = replace the entire scratchpad. append = add to the end (a blank line separator is inserted). clear = empty it."
                  ),
                content: z
                  .string()
                  .optional()
                  .describe("Required for set/append. Ignored for clear."),
              }),
              execute: async ({ action, content }) => {
                if (action === "clear") {
                  scratchpad = "";
                } else if (action === "set") {
                  scratchpad = content ?? "";
                } else if (action === "append") {
                  const sep = scratchpad && content ? "\n\n" : "";
                  scratchpad = `${scratchpad}${sep}${content ?? ""}`;
                }
                send("scratchpad_update", { content: scratchpad });
                const len = scratchpad.length;
                return `Scratchpad ${action}: now ${len} char${len === 1 ? "" : "s"}.`;
              },
            }),

            scratchpad_research: tool({
              description:
                "Run one or more web research queries (Exa answer) and APPEND synthesized findings to the scratchpad. Use this when you need to gather context that should NOT go into a cell. Multiple queries run in parallel.",
              inputSchema: z.object({
                queries: z
                  .array(z.string())
                  .describe(
                    "Questions/topics to research. Each runs in parallel and is appended to the scratchpad with citations. Example: ['What does Prime Intellect do?', 'Typical fields for a B2B lead']."
                  ),
              }),
              execute: async ({ queries }) => {
                const blocks = await Promise.all(
                  queries.map(async (q) => {
                    try {
                      const r = await getExa().answer(q);
                      const answer =
                        typeof r.answer === "string"
                          ? r.answer
                          : JSON.stringify(r.answer);
                      const citations = (r.citations ?? [])
                        .slice(0, 3)
                        .map((c) => `  - ${c.title ?? "(untitled)"}: ${c.url ?? ""}`)
                        .join("\n");
                      return `## ${q}\n\n${answer}${citations ? `\n\nSources:\n${citations}` : ""}`;
                    } catch (err) {
                      const msg = err instanceof Error ? err.message : String(err);
                      return `## ${q}\n\n(research failed: ${msg})`;
                    }
                  })
                );
                const addition = blocks.join("\n\n---\n\n");
                const sep = scratchpad ? "\n\n---\n\n" : "";
                scratchpad = `${scratchpad}${sep}${addition}`;
                send("scratchpad_update", { content: scratchpad });
                return `Appended ${queries.length} research finding${queries.length === 1 ? "" : "s"} to the scratchpad.`;
              },
            }),

            write_cells: tool({
              description:
                "Write known/literal values to one or more cells (headers, labels, math, formulas, anything you already know).",
              inputSchema: z.object({
                cells: z.array(
                  z.object({
                    row: z.number().describe("1-based row number."),
                    col: z.string().describe("Column letter (A-Z)."),
                    value: z.string().describe("Value to write."),
                  })
                ),
              }),
              execute: async ({ cells }) => {
                for (const c of cells) {
                  settle(`${c.col.toUpperCase()}${c.row}`, c.value);
                }
                send("write_cells", { cells });
                return `Wrote ${cells.length} cell${cells.length === 1 ? "" : "s"}.`;
              },
            }),

            dispatch_search: tool({
              description:
                "Dispatch parallel search sub-agents to fill cells with values that require web search. Each query becomes ONE independent sub-agent that fills ONE cell.",
              inputSchema: z.object({
                queries: z.array(
                  z.object({
                    row: z.number().describe("1-based row number."),
                    col: z.string().describe("Column letter (A-Z)."),
                    query: z
                      .string()
                      .describe(
                        "Self-contained query for this single cell. May contain {{A2}}-style cell references that will be substituted with the actual cell value at execute time (waiting for the cell to be filled if needed)."
                      ),
                    depends_on: z
                      .array(z.string())
                      .optional()
                      .describe("Optional list of cell addresses (e.g. ['A2','B5']) this query depends on. The sub-agent will wait for those cells to be filled before running."),
                    unique_in_column: z
                      .boolean()
                      .optional()
                      .describe("If true, the resolved value MUST be unique within its column. As parallel sub-agents settle, any cell whose result duplicates an already-settled value in this column is auto-retried with the avoid-list appended to its prompt. Use this for 'N distinct items' style requests (20 unique companies, 10 different book titles, etc.)."),
                  })
                ),
              }),
              execute: async ({ queries }) => {
                // Pre-pass: declare pending for every target so dependents can wait.
                // emitCellPendingOnce dedupes against anything streaming already emitted.
                for (const q of queries) {
                  emitCellPendingOnce(q.row, q.col, q.query);
                }

                // dispatchSearchQuery is idempotent — if a sub-agent was already
                // started during streaming, this just awaits the existing promise.
                const results = await Promise.all(
                  queries.map(async (q) => {
                    const r = await dispatchSearchQuery({
                      row: q.row,
                      col: q.col,
                      query: q.query,
                      depends_on: q.depends_on,
                      unique_in_column: q.unique_in_column,
                    });
                    return { ...q, ...r };
                  })
                );

                const okCount = results.filter((r) => r.ok).length;
                const failed = results.length - okCount;
                if (failed === 0) {
                  return `Filled ${okCount} cell${okCount === 1 ? "" : "s"}.`;
                }
                const failures = results
                  .filter((r) => !r.ok)
                  .map((r) => `${r.col}${r.row}: ${r.error ?? "unknown"}`)
                  .join("; ");
                return `Filled ${okCount}/${results.length} cells. Failures: ${failures}`;
              },
            }),

            dispatch_python: tool({
              description:
                "Dispatch Python code execution for one or more cells. Each entry's code runs in a sandbox; the LAST line printed to stdout becomes the cell value. Use for math, derivations, string ops — anything deterministic. Helpers `sheet` (dict) and `cell(addr)` are pre-injected.",
              inputSchema: z.object({
                queries: z.array(
                  z.object({
                    row: z.number().describe("1-based row number."),
                    col: z.string().describe("Column letter (A-Z)."),
                    code: z
                      .string()
                      .describe(
                        "Python code. MUST end by printing the cell value as the final line. Use cell('A2') or sheet['A2'] to read other cells. If genuinely uncomputable, the final printed line MUST be exactly 'SUBAGENT_FAIL: <reason>'."
                      ),
                    description: z
                      .string()
                      .optional()
                      .describe("Short human-readable summary of what the code computes (shown in the inspector)."),
                    depends_on: z
                      .array(z.string())
                      .optional()
                      .describe("Optional list of cell addresses (e.g. ['A2']) the code depends on. Execution waits for those cells to be filled before running, so cell()/sheet[] reflects the live values."),
                    packages: z
                      .array(z.string())
                      .optional()
                      .describe("Optional list of pip package names to install before running the code (e.g. ['numpy','sympy']). Installs are cached for the duration of this dispatch call, so requesting the same package across multiple queries is free after the first."),
                  })
                ),
              }),
              execute: async ({ queries }) => {
                for (const q of queries) {
                  emitCellPendingOnce(q.row, q.col, q.description ?? "(python)");
                }

                let sandbox: Sandbox | null = null;
                let sandboxChain: Promise<unknown> = Promise.resolve();

                const sandboxEnvs: Record<string, string> = {};
                if (process.env.EXA_API_KEY) sandboxEnvs.EXA_API_KEY = process.env.EXA_API_KEY;
                if (process.env.OPENAI_API_KEY) sandboxEnvs.OPENAI_API_KEY = process.env.OPENAI_API_KEY;
                if (process.env.ANTHROPIC_API_KEY)
                  sandboxEnvs.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

                try {
                  sandbox = await Sandbox.create({
                    apiKey: process.env.E2B_API_KEY,
                    envs: sandboxEnvs,
                  });
                  const sb = sandbox;
                  const installed = new Set<string>();

                  async function ensurePackages(pkgs: string[]): Promise<void> {
                    const toInstall = pkgs
                      .map((p) => p.trim())
                      .filter((p) => p.length > 0 && !installed.has(p));
                    if (toInstall.length === 0) return;
                    const code =
                      `import subprocess, sys\n` +
                      `subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", ${toInstall
                        .map((p) => JSON.stringify(p))
                        .join(", ")}])`;
                    const r = await sb.runCode(code, { timeoutMs: 180_000 });
                    if (r.error) {
                      throw new Error(
                        `pip install ${toInstall.join(" ")} failed: ${r.error.value || r.error.name}`,
                      );
                    }
                    for (const p of toInstall) installed.add(p);
                  }

                  const results = await Promise.all(
                    queries.map(async (q) => {
                      const addr = `${q.col.toUpperCase()}${q.row}`;
                      try {
                        if (q.depends_on?.length) await awaitCells(q.depends_on);
                      } catch (err) {
                        const msg = err instanceof Error ? err.message : String(err);
                        failCell(addr, msg);
                        send("cell_error", { row: q.row, col: q.col, message: msg });
                        send("subagent_event", { row: q.row, col: q.col, kind: "error", message: msg });
                        return { ok: false as const, row: q.row, col: q.col, error: msg };
                      }

                      // Serialize codeRun on the shared sandbox via a chain.
                      const myTurn = sandboxChain;
                      let release!: () => void;
                      sandboxChain = new Promise<void>((r) => {
                        release = r;
                      });
                      await myTurn;

                      try {
                        if (q.packages?.length) {
                          send("subagent_event", {
                            row: q.row,
                            col: q.col,
                            kind: "tool_call",
                            tool: "pip_install",
                            input: { packages: q.packages },
                          });
                          try {
                            await ensurePackages(q.packages);
                            send("subagent_event", {
                              row: q.row,
                              col: q.col,
                              kind: "tool_result",
                              tool: "pip_install",
                              output: { installed: q.packages },
                            });
                          } catch (err) {
                            const msg = err instanceof Error ? err.message : String(err);
                            failCell(addr, msg);
                            send("cell_error", { row: q.row, col: q.col, message: msg });
                            send("subagent_event", { row: q.row, col: q.col, kind: "error", message: msg });
                            return { ok: false as const, row: q.row, col: q.col, error: msg };
                          }
                        }

                        send("subagent_event", {
                          row: q.row,
                          col: q.col,
                          kind: "tool_call",
                          tool: "python_exec",
                          input: { code: q.code },
                        });
                        const preamble = buildPythonPreamble(liveSheet);
                        const r = await sb.runCode(preamble + q.code, { timeoutMs: 60_000 });
                        const stdout = r.logs.stdout.join("");
                        const stderr = r.logs.stderr.join("");
                        send("subagent_event", {
                          row: q.row,
                          col: q.col,
                          kind: "tool_result",
                          tool: "python_exec",
                          output: {
                            exitCode: r.error ? 1 : 0,
                            stdout: stdout + (stderr ? `\n[stderr]\n${stderr}` : ""),
                          },
                        });

                        if (r.error) {
                          const msg = `${r.error.name}: ${r.error.value}`.slice(0, 400);
                          failCell(addr, msg);
                          send("cell_error", { row: q.row, col: q.col, message: msg });
                          send("subagent_event", { row: q.row, col: q.col, kind: "error", message: msg });
                          return { ok: false as const, row: q.row, col: q.col, error: msg };
                        }

                        const lines = stdout.trimEnd().split("\n").filter((l) => l.length > 0);
                        const value = lines.length > 0 ? lines[lines.length - 1] : "";

                        if (value.startsWith("SUBAGENT_FAIL")) {
                          const reason =
                            value.replace(/^SUBAGENT_FAIL[:\s]*/, "").trim() ||
                            "Python sub-agent declined to compute.";
                          failCell(addr, reason);
                          send("cell_error", { row: q.row, col: q.col, message: reason });
                          send("subagent_event", { row: q.row, col: q.col, kind: "error", message: reason });
                          return { ok: false as const, row: q.row, col: q.col, error: reason };
                        }

                        if (!value) {
                          const msg = "Python produced no output.";
                          failCell(addr, msg);
                          send("cell_error", { row: q.row, col: q.col, message: msg });
                          send("subagent_event", { row: q.row, col: q.col, kind: "error", message: msg });
                          return { ok: false as const, row: q.row, col: q.col, error: msg };
                        }

                        settle(addr, value);
                        send("cell_result", { row: q.row, col: q.col, value });
                        send("subagent_event", { row: q.row, col: q.col, kind: "done", value });
                        return { ok: true as const, row: q.row, col: q.col };
                      } catch (err) {
                        const msg = err instanceof Error ? err.message : String(err);
                        failCell(addr, msg);
                        send("cell_error", { row: q.row, col: q.col, message: msg });
                        send("subagent_event", { row: q.row, col: q.col, kind: "error", message: msg });
                        return { ok: false as const, row: q.row, col: q.col, error: msg };
                      } finally {
                        release();
                      }
                    }),
                  );

                  const okCount = results.filter((r) => r.ok).length;
                  const failed = results.length - okCount;
                  if (failed === 0) {
                    return `Ran ${okCount} python cell${okCount === 1 ? "" : "s"}.`;
                  }
                  const failures = results
                    .filter((r) => !r.ok)
                    .map((r) => `${r.col}${r.row}: ${"error" in r ? r.error : "unknown"}`)
                    .join("; ");
                  return `Ran ${okCount}/${results.length} python cells. Failures: ${failures}`;
                } catch (err) {
                  const msg = err instanceof Error ? err.message : String(err);
                  for (const q of queries) {
                    failCell(`${q.col.toUpperCase()}${q.row}`, `Sandbox error: ${msg}`);
                    send("cell_error", { row: q.row, col: q.col, message: `Sandbox error: ${msg}` });
                    send("subagent_event", {
                      row: q.row,
                      col: q.col,
                      kind: "error",
                      message: `Sandbox error: ${msg}`,
                    });
                  }
                  return `Sandbox error: ${msg}`;
                } finally {
                  if (sandbox) {
                    sandbox.kill().catch(() => {});
                  }
                }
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
              if (buf.toolName === "dispatch_search") {
                const queries = extractStreamedQueries(buf.text);
                for (const q of queries) {
                  if (typeof q.query !== "string") continue;
                  emitCellPendingOnce(q.row, q.col, q.query);
                  // Eagerly start the sub-agent the moment its query parses.
                  dispatchSearchQuery({
                    row: q.row,
                    col: q.col,
                    query: q.query,
                    depends_on: q.depends_on,
                    unique_in_column: q.unique_in_column,
                  });
                }
              } else if (buf.toolName === "dispatch_python") {
                const queries = extractStreamedQueries(buf.text);
                for (const q of queries) {
                  if (typeof q.code !== "string") continue;
                  emitCellPendingOnce(q.row, q.col, q.description ?? "(python)");
                  // Python jobs need the shared sandbox; can't kick those off until execute.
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
        try { controller.close(); } catch {}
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
