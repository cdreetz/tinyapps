import { streamText } from "ai";
import { openai } from "@ai-sdk/openai";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export type SendSse = (event: string, data: unknown) => void;

export function extractPythonCode(text: string): string {
  const fenced = text.match(/```(?:python|py)?\s*([\s\S]*?)```/i);
  return (fenced ? fenced[1] : text).trim();
}

export async function streamProgramFromModel({
  system,
  messages,
  send,
}: {
  system: string;
  messages: ChatMessage[];
  send: SendSse;
}): Promise<string> {
  let rawProgram = "";
  const result = streamText({
    model: openai("gpt-5.4"),
    system,
    messages,
  });

  for await (const event of result.fullStream) {
    switch (event.type) {
      case "text-delta":
        rawProgram += event.text;
        send("code_delta", { text: event.text });
        break;
      case "error":
        send("error", { message: String(event.error) });
        break;
    }
  }

  return extractPythonCode(rawProgram);
}

export function createSseStream(
  start: (send: SendSse) => Promise<void>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();

  return new ReadableStream({
    async start(controller) {
      let closed = false;
      const send: SendSse = (event, data) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
          );
        } catch {
          closed = true;
        }
      };

      try {
        await start(send);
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
}

export function sseResponse(stream: ReadableStream<Uint8Array>): Response {
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Content-Encoding": "identity",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

export function buildProgramMessages(body: unknown): ChatMessage[] {
  if (!body || typeof body !== "object") return [];
  const candidate = (body as { messages?: unknown; prompt?: unknown }).messages;
  if (Array.isArray(candidate) && candidate.length > 0) {
    return candidate
      .map((m) => {
        if (!m || typeof m !== "object") return null;
        const role = (m as { role?: unknown }).role;
        const content = (m as { content?: unknown }).content;
        if ((role === "user" || role === "assistant") && typeof content === "string") {
          return { role, content };
        }
        return null;
      })
      .filter((m): m is ChatMessage => m !== null);
  }
  const prompt = (body as { prompt?: unknown }).prompt;
  return typeof prompt === "string" ? [{ role: "user", content: prompt }] : [];
}
