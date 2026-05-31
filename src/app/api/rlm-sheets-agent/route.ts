import {
  buildProgramMessages,
  createSseStream,
  sseResponse,
  streamProgramFromModel,
  type ChatMessage,
} from "@/lib/rlm/host";
import { buildSandboxEnv, createDaytonaPythonSandbox } from "@/lib/rlm/daytona";
import { buildExecutablePython } from "@/lib/rlm/runtime";
import { createRuntimeStdoutParser } from "@/lib/rlm/stdout";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface SheetSnapshot {
  [key: string]: string;
}

function rcKeyToAddr(key: string): string {
  const [r, c] = key.split(":");
  return `${String.fromCharCode(65 + parseInt(c))}${parseInt(r) + 1}`;
}

function buildAddressedSheet(sheet: SheetSnapshot): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(sheet || {})) {
    out[rcKeyToAddr(key)] = value;
  }
  return out;
}

function buildSheetContext(sheet: Record<string, string>): string {
  const entries = Object.entries(sheet);
  if (entries.length === 0) return "(empty spreadsheet)";
  return entries.map(([addr, value]) => `${addr}: ${value}`).join("\n");
}

function buildSheetsSystemPrompt(): string {
  return `You are the top-level controller for RLM Sheets.

Output ONLY Python code. Do not use Markdown fences.

Your code runs in a Daytona Python REPL with these helpers:
- sheet.get("A1") reads a raw cell string.
- sheet.set("A1", value) writes one cell.
- sheet.set_many([("A1", "Header"), ("B1", "Value")]) writes many cells.
- sheet.write_table("A1", rows) writes a rectangular table from a list of row lists.
- sheet.pending("A2", "short description") marks a cell as working before expensive work.
- sheet.note("A2", "trace text") adds per-cell trace text.
- sheet.error("A2", "message") marks a cell failed.
- scratchpad.read(), scratchpad.write(text), scratchpad.append(text), scratchpad.clear().
- rlm(prompt, cell=None) recursively generates and executes a Python program for a subtask.
- llm(prompt, cell=None) asks a normal language model for direct text.
- search(query, cell=None) asks Exa for a web answer.
- note(text), remember(key, value), recall(key), context().
- final(value) submits a brief final response to the chat.

Use the same user-facing behavior as a spreadsheet assistant:
- Rows are 1-based. Columns are A-Z only.
- Use cells for committed results, not scratch planning.
- Use scratchpad for notes, plans, or research summaries the user asked to preserve.
- For web/current/public facts, use search(...) or rlm(...) with search inside.
- For computation, use normal Python.
- For independent cell work, use rlm(..., cell="A2") or search(..., cell="A2") so the trace maps to the cell.
- Before long-running work for a cell, call sheet.pending("A2", "...").
- End with final("brief summary").`;
}

export async function POST(req: Request) {
  const body = await req.json();
  const messages = buildProgramMessages(body);
  const addressedSheet = buildAddressedSheet((body?.sheet || {}) as SheetSnapshot);
  const scratchpad = typeof body?.scratchpad === "string" ? body.scratchpad : "";

  const stream = createSseStream(async (send) => {
    if (messages.length === 0) {
      send("error", { message: "Missing RLM Sheets task." });
      return;
    }

    const lastUserIdx = (() => {
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === "user") return i;
      }
      return -1;
    })();

    const aiMessages: ChatMessage[] = messages.map((m, i) => {
      if (i !== lastUserIdx) return m;
      return {
        role: m.role,
        content: `${m.content}

<current_sheet>
${buildSheetContext(addressedSheet)}
</current_sheet>

<scratchpad>
${scratchpad || "(empty)"}
</scratchpad>`,
      };
    });

    const toolCallId = "rlm-program";
    send("tool_call_start", { toolCallId, toolName: "rlm_program" });

    const program = await streamProgramFromModel({
      system: buildSheetsSystemPrompt(),
      messages: aiMessages,
      send,
    });
    send("tool_call", {
      toolCallId,
      toolName: "rlm_program",
      input: { code: program },
    });

    const sandbox = await createDaytonaPythonSandbox(buildSandboxEnv());
    const parser = createRuntimeStdoutParser({
      send,
      onRuntimeEvent: (event, data) => {
        if (
          event === "cell_pending" ||
          event === "cell_result" ||
          event === "cell_error" ||
          event === "subagent_event" ||
          event === "scratchpad_update"
        ) {
          send(event, data);
          return;
        }
        if (event === "final") {
          const value = typeof data.value === "string" ? data.value : "";
          if (value) send("text_delta", { text: value });
          return;
        }
        if (event === "error") {
          send("error", { message: data.message ?? "RLM runtime error" });
        }
      },
    });

    try {
      const result = await sandbox.run({
        code: buildExecutablePython({
          mode: "sheets",
          sheet: addressedSheet,
          scratchpad,
          code: program,
        }),
        timeout: 300,
        onStdout: parser.push,
        onStderr: (text) => send("stderr", { text }),
      });
      parser.flush();

      if (result.error) {
        send("error", {
          message: `${result.error.name}: ${result.error.value}`,
        });
        send("tool_result", {
          toolCallId,
          toolName: "rlm_program",
          output: { text: `Program failed: ${result.error.name}: ${result.error.value}` },
        });
      } else {
        send("tool_result", {
          toolCallId,
          toolName: "rlm_program",
          output: { text: "Program completed." },
        });
      }
      send("done", {});
    } finally {
      await sandbox.dispose();
    }
  });

  return sseResponse(stream);
}
