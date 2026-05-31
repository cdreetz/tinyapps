import {
  buildProgramMessages,
  createSseStream,
  sseResponse,
  streamProgramFromModel,
} from "@/lib/rlm/host";
import { buildSandboxEnv, createDaytonaPythonSandbox } from "@/lib/rlm/daytona";
import { buildExecutablePython } from "@/lib/rlm/runtime";
import { createRuntimeStdoutParser } from "@/lib/rlm/stdout";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SYSTEM_PROMPT = `You are the top-level controller for an RLM demo.

Output ONLY Python code. Do not use Markdown fences.

Your code will run in a Daytona Python REPL with these helpers:
- rlm(prompt): recursively generate and execute another Python program for a subtask.
- llm(prompt): ask a normal language model for direct text.
- search(query): ask Exa for a web answer.
- note(text): append an inspectable note to the RLM context.
- remember(key, value), recall(key), context(): use persistent scratch state.
- final(value): submit the final answer to the user.

Use the RLM style intentionally:
- Write a real program to solve the task.
- Use rlm(...) when a subproblem can be delegated recursively.
- Use direct Python for computation, parsing, iteration, aggregation, and checks.
- Call final(...) exactly once with the final response.

Keep the program compact and inspectable.`;

export async function POST(req: Request) {
  const body = await req.json();
  const messages = buildProgramMessages(body);

  const stream = createSseStream(async (send) => {
    if (messages.length === 0) {
      send("error", { message: "Missing RLM task." });
      return;
    }

    const program = await streamProgramFromModel({
      system: SYSTEM_PROMPT,
      messages,
      send,
    });
    send("rlm_event", { kind: "program", code: program });

    const sandbox = await createDaytonaPythonSandbox(buildSandboxEnv());
    const parser = createRuntimeStdoutParser({
      send,
      onRuntimeEvent: (event, data) => {
        const payload = { kind: event, ...data };
        send("rlm_event", payload);
      },
    });

    try {
      const result = await sandbox.run({
        code: buildExecutablePython({ mode: "demo", code: program }),
        timeout: 240,
        onStdout: parser.push,
        onStderr: (text) => send("stderr", { text }),
      });
      parser.flush();

      if (result.error) {
        send("rlm_event", {
          kind: "error",
          name: result.error.name,
          message: result.error.value,
        });
        send("error", {
          message: `${result.error.name}: ${result.error.value}`,
        });
      }
      send("done", {});
    } finally {
      await sandbox.dispose();
    }
  });

  return sseResponse(stream);
}
