"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type RlmEvent = {
  kind: string;
  id?: string;
  depth?: number;
  prompt?: string;
  code?: string;
  value?: string;
  text?: string;
  message?: string;
  name?: string;
};

type Message = {
  id: number;
  role: "user" | "assistant";
  text: string;
};

function eventTitle(ev: RlmEvent): string {
  switch (ev.kind) {
    case "sandbox_start":
      return "sandbox";
    case "program":
      return "top-level program";
    case "rlm_call":
      return `RLM call${ev.depth != null ? ` depth ${ev.depth}` : ""}`;
    case "rlm_code":
      return `generated program${ev.depth != null ? ` depth ${ev.depth}` : ""}`;
    case "rlm_result":
      return "RLM result";
    case "llm_call":
      return "LLM call";
    case "llm_result":
      return "LLM result";
    case "note":
      return "note";
    case "final":
      return "final";
    case "error":
      return "error";
    default:
      return ev.kind;
  }
}

export default function RlmDemoApp() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [program, setProgram] = useState("");
  const [events, setEvents] = useState<RlmEvent[]>([]);
  const [stdout, setStdout] = useState("");
  const [stderr, setStderr] = useState("");
  const [finalText, setFinalText] = useState("");
  const traceRef = useRef<HTMLDivElement>(null);
  const consoleRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (traceRef.current) traceRef.current.scrollTop = traceRef.current.scrollHeight;
  }, [events, program]);

  useEffect(() => {
    if (consoleRef.current) consoleRef.current.scrollTop = consoleRef.current.scrollHeight;
  }, [stdout, stderr]);

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const prompt = input.trim();
      if (!prompt || isLoading) return;

      setInput("");
      setIsLoading(true);
      setProgram("");
      setEvents([]);
      setStdout("");
      setStderr("");
      setFinalText("");

      const userMsg: Message = { id: Date.now(), role: "user", text: prompt };
      const assistantId = Date.now() + 1;
      setMessages((prev) => [
        ...prev,
        userMsg,
        { id: assistantId, role: "assistant", text: "" },
      ]);

      try {
        const history = [...messages, userMsg].map((m) => ({
          role: m.role,
          content: m.text,
        }));
        const res = await fetch("/api/rlm-demo-agent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages: history }),
        });

        const reader = res.body?.getReader();
        if (!reader) return;

        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          let eventType = "";
          for (const line of lines) {
            if (line.startsWith("event: ")) {
              eventType = line.slice(7);
            } else if (line.startsWith("data: ")) {
              const data = JSON.parse(line.slice(6));
              if (eventType === "code_delta") {
                setProgram((p) => p + data.text);
              } else if (eventType === "rlm_event") {
                const ev = data as RlmEvent;
                setEvents((prev) => [...prev, ev]);
                if (ev.kind === "final") {
                  const text = ev.value ?? ev.text ?? "";
                  setFinalText(text);
                  setMessages((prev) =>
                    prev.map((m) => (m.id === assistantId ? { ...m, text } : m)),
                  );
                }
              } else if (eventType === "stdout") {
                setStdout((s) => s + data.text);
              } else if (eventType === "stderr") {
                setStderr((s) => s + data.text);
              } else if (eventType === "error") {
                const text = `Error: ${data.message}`;
                setFinalText(text);
                setMessages((prev) =>
                  prev.map((m) => (m.id === assistantId ? { ...m, text } : m)),
                );
              }
            }
          }
        }
      } catch (err) {
        const text = `Error: ${String(err)}`;
        setFinalText(text);
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, text } : m)),
        );
      } finally {
        setIsLoading(false);
      }
    },
    [input, isLoading, messages],
  );

  return (
    <div className="h-full w-full flex bg-[#f1f3f4] p-2 gap-2 overflow-hidden font-['Arial',sans-serif]">
      <section className="w-[320px] min-w-[280px] bg-white border border-[#dadce0] rounded-md shadow-sm flex flex-col overflow-hidden">
        <div className="h-9 flex items-center px-3 border-b border-[#e0e0e0] text-[13px] font-medium text-[#202124] gap-2 shrink-0">
          <span className={`w-2 h-2 rounded-full ${isLoading ? "bg-[#fbbc04] animate-pulse" : "bg-[#1a73e8]"}`} />
          <span>RLM Demo</span>
          {isLoading && <span className="ml-auto text-[11px] text-[#5f6368]">working...</span>}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2 bg-[#f8f9fa]">
          {messages.length === 0 && (
            <span className="text-[#5f6368] text-[12px]">Give the RLM a task...</span>
          )}
          {messages.map((msg) => (
            <div key={msg.id} className={msg.role === "user" ? "flex justify-end" : "flex justify-start"}>
              <div
                className={`max-w-[90%] rounded-2xl px-3 py-2 text-[12px] whitespace-pre-wrap leading-snug ${
                  msg.role === "user"
                    ? "bg-[#1a73e8] text-white"
                    : "bg-white text-[#202124] border border-[#e0e0e0]"
                }`}
              >
                {msg.text || (msg.role === "assistant" && isLoading ? "thinking..." : "")}
              </div>
            </div>
          ))}
          {finalText && messages.length === 0 && (
            <div className="rounded-md border border-[#e0e0e0] bg-white p-3 text-[12px] text-[#202124] whitespace-pre-wrap">
              {finalText}
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="shrink-0 border-t border-[#e0e0e0] p-2 bg-white">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={isLoading ? "Thinking..." : "Message the RLM..."}
            disabled={isLoading}
            className="w-full bg-[#f1f3f4] text-[#202124] text-[13px] rounded-full px-4 py-2 outline-none border border-transparent focus:border-[#1a73e8] focus:bg-white placeholder-[#5f6368] disabled:opacity-50"
          />
        </form>
      </section>

      <section className="flex-1 min-w-0 bg-white border border-[#dadce0] rounded-md shadow-sm flex flex-col overflow-hidden">
        <div className="h-9 flex items-center px-3 border-b border-[#e0e0e0] text-[13px] font-medium text-[#202124] shrink-0">
          RLM context
        </div>
        <div ref={traceRef} className="flex-1 min-h-0 overflow-y-auto bg-[#f8f9fa] p-2 space-y-2">
          {program && (
            <TraceBlock title="top-level stream" code={program} />
          )}
          {events.map((ev, idx) => (
            <TraceEventRow key={`${idx}-${ev.kind}-${ev.id ?? ""}`} ev={ev} />
          ))}
          {!program && events.length === 0 && (
            <span className="text-[#5f6368] text-[12px]">No RLM context yet.</span>
          )}
        </div>
      </section>

      <section className="w-[320px] min-w-[260px] bg-white border border-[#dadce0] rounded-md shadow-sm flex flex-col overflow-hidden">
        <div className="h-9 flex items-center px-3 border-b border-[#e0e0e0] text-[13px] font-medium text-[#202124] shrink-0">
          Sandbox context
        </div>
        <div ref={consoleRef} className="flex-1 min-h-0 overflow-y-auto bg-[#202124] p-2 text-[11px]">
          {!stdout && !stderr && (
            <span className="text-[#9aa0a6]">No sandbox output yet.</span>
          )}
          {stdout && <pre className="whitespace-pre-wrap break-words text-[#e8eaed]">{stdout}</pre>}
          {stderr && <pre className="whitespace-pre-wrap break-words text-[#f28b82]">{stderr}</pre>}
        </div>
      </section>
    </div>
  );
}

function TraceBlock({ title, code }: { title: string; code: string }) {
  return (
    <div className="border border-[#e0e0e0] bg-white rounded-md overflow-hidden">
      <div className="px-2 py-1 text-[11px] font-medium text-[#1967d2] border-b border-[#e0e0e0]">
        {title}
      </div>
      <pre className="p-2 text-[11px] text-[#202124] whitespace-pre-wrap break-words leading-snug">
        {code}
      </pre>
    </div>
  );
}

function TraceEventRow({ ev }: { ev: RlmEvent }) {
  const body = ev.code ?? ev.prompt ?? ev.value ?? ev.text ?? ev.message ?? "";
  const isCode = !!ev.code;
  const color =
    ev.kind === "error"
      ? "text-[#c5221f]"
      : ev.kind === "final" || ev.kind === "rlm_result" || ev.kind === "llm_result"
        ? "text-[#1e8e3e]"
        : "text-[#1967d2]";

  return (
    <div className="border border-[#e0e0e0] bg-white rounded-md overflow-hidden">
      <div className={`px-2 py-1 text-[11px] font-medium border-b border-[#e0e0e0] ${color}`}>
        {eventTitle(ev)}
        {ev.name ? <span className="text-[#5f6368] font-normal"> · {ev.name}</span> : null}
      </div>
      {body && (
        <pre
          className={`p-2 text-[11px] whitespace-pre-wrap break-words leading-snug ${
            isCode ? "text-[#202124]" : "text-[#3c4043] font-['Arial',sans-serif]"
          }`}
        >
          {body}
        </pre>
      )}
    </div>
  );
}
