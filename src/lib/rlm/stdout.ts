import type { SendSse } from "./host";

const RLM_EVENT_PREFIX = "__RLM_EVENT__";

type RuntimeEventHandler = (event: string, data: Record<string, unknown>) => void;

export function createRuntimeStdoutParser({
  send,
  onRuntimeEvent,
}: {
  send: SendSse;
  onRuntimeEvent: RuntimeEventHandler;
}): {
  push: (chunk: string) => void;
  flush: () => void;
} {
  let buffer = "";

  function handleLine(line: string) {
    if (!line) return;
    if (line.startsWith(RLM_EVENT_PREFIX)) {
      const raw = line.slice(RLM_EVENT_PREFIX.length);
      try {
        const payload = JSON.parse(raw) as {
          event?: unknown;
          data?: unknown;
        };
        if (
          typeof payload.event === "string" &&
          payload.data &&
          typeof payload.data === "object"
        ) {
          onRuntimeEvent(payload.event, payload.data as Record<string, unknown>);
        } else if (typeof payload.event === "string") {
          onRuntimeEvent(payload.event, {});
        }
      } catch (err) {
        send("stdout", { text: `${line}\n` });
        send("error", {
          message: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }
    send("stdout", { text: `${line}\n` });
  }

  return {
    push(chunk) {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) handleLine(line);
    },
    flush() {
      if (!buffer) return;
      handleLine(buffer);
      buffer = "";
    },
  };
}
