"use client";

import { useState, useRef, useCallback, useEffect } from "react";

interface SheetSnapshot {
  [key: string]: string;
}

interface Activity {
  toolCallId: string;
  toolName: string;
  state: "starting" | "running" | "done";
  summary?: string;
  result?: string;
}

interface Message {
  id: number;
  role: "user" | "assistant";
  text: string;
  activities?: Activity[];
}

interface TurnStats {
  pending: number;
  done: number;
  errors: number;
}

interface SheetChatProps {
  agentEndpoint?: string;
  assistantLabel?: string;
  emptyStateText?: string;
  getSheetSnapshot: () => SheetSnapshot;
  getScratchpad: () => string;
  onScratchpadUpdate: (content: string) => void;
  onWriteCells: (cells: { row: number; col: string; value: string }[]) => void;
  onCellPending: (row: number, col: string, query: string) => void;
  onCellRetrying: (
    row: number,
    col: string,
    attempt: number,
    max: number,
    message: string
  ) => void;
  onCellResult: (row: number, col: string, value: string) => void;
  onCellError: (row: number, col: string, message: string) => void;
  onSubAgentEvent: (row: number, col: string, event: Record<string, unknown>) => void;
}

function summarizeInput(toolName: string, input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const obj = input as Record<string, unknown>;
  if (toolName === "scratchpad_research") {
    const queries = (obj.queries as string[] | undefined) ?? [];
    if (queries.length === 0) return "";
    const first = queries[0];
    const preview = first.length > 60 ? `${first.slice(0, 60)}…` : first;
    return queries.length === 1
      ? `“${preview}”`
      : `${queries.length} queries · “${preview}”, …`;
  }
  if (toolName === "scratchpad_write") {
    const action = obj.action as string | undefined;
    const content = (obj.content as string | undefined) ?? "";
    const preview = content.length > 50 ? `${content.slice(0, 50)}…` : content;
    if (action === "clear") return "clear";
    return `${action ?? "write"}${preview ? ` · "${preview}"` : ""}`;
  }
  if (toolName === "write_cells") {
    const cells = (obj.cells as Array<{ row: number; col: string }> | undefined) ?? [];
    const labels = cells.slice(0, 4).map((c) => `${c.col}${c.row}`).join(", ");
    return cells.length === 0
      ? ""
      : cells.length > 4
        ? `${cells.length} cells (${labels}, …)`
        : `${cells.length} cell${cells.length === 1 ? "" : "s"} (${labels})`;
  }
  if (toolName === "dispatch_search" || toolName === "dispatch_python") {
    const queries = (obj.queries as Array<{ row: number; col: string }> | undefined) ?? [];
    const labels = queries.slice(0, 4).map((q) => `${q.col}${q.row}`).join(", ");
    return queries.length === 0
      ? ""
      : queries.length > 4
        ? `${queries.length} cells (${labels}, …)`
        : `${queries.length} cell${queries.length === 1 ? "" : "s"} (${labels})`;
  }
  return "";
}

function summarizeOutput(output: unknown): string {
  if (typeof output === "string") return output;
  if (output && typeof output === "object" && "text" in output) {
    const t = (output as { text?: unknown }).text;
    if (typeof t === "string") return t;
  }
  return "";
}

const TOOL_LABEL: Record<string, string> = {
  scratchpad_write: "scratchpad",
  scratchpad_research: "research → scratchpad",
  write_cells: "write cells",
  dispatch_search: "search",
  dispatch_python: "python",
};

function toolLabel(name: string): string {
  return TOOL_LABEL[name] ?? name;
}

export default function SheetChat({
  agentEndpoint = "/api/sheets-agent",
  assistantLabel = "Assistant",
  emptyStateText = "Ask the agent to fill in your spreadsheet…",
  getSheetSnapshot,
  getScratchpad,
  onScratchpadUpdate,
  onWriteCells,
  onCellPending,
  onCellRetrying,
  onCellResult,
  onCellError,
  onSubAgentEvent,
}: SheetChatProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [turnStats, setTurnStats] = useState<TurnStats>({ pending: 0, done: 0, errors: 0 });
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, turnStats]);

  const updateAssistant = useCallback(
    (assistantId: number, fn: (m: Message) => Message) => {
      setMessages((prev) => prev.map((m) => (m.id === assistantId ? fn(m) : m)));
    },
    []
  );

  const upsertActivity = useCallback(
    (assistantId: number, toolCallId: string, patch: Partial<Activity> & { toolName: string }) => {
      updateAssistant(assistantId, (m) => {
        const acts = m.activities ?? [];
        const idx = acts.findIndex((a) => a.toolCallId === toolCallId);
        if (idx === -1) {
          return {
            ...m,
            activities: [
              ...acts,
              {
                toolCallId,
                toolName: patch.toolName,
                state: patch.state ?? "starting",
                summary: patch.summary,
                result: patch.result,
              },
            ],
          };
        }
        const next = acts.slice();
        next[idx] = { ...next[idx], ...patch };
        return { ...m, activities: next };
      });
    },
    [updateAssistant]
  );

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const prompt = input.trim();
      if (!prompt || isLoading) return;

      setInput("");
      setIsLoading(true);
      setTurnStats({ pending: 0, done: 0, errors: 0 });

      const userMsg: Message = { id: Date.now(), role: "user", text: prompt };
      setMessages((prev) => [...prev, userMsg]);

      const assistantId = Date.now() + 1;
      setMessages((prev) => [...prev, { id: assistantId, role: "assistant", text: "" }]);

      try {
        const sheet = getSheetSnapshot();
        const scratchpad = getScratchpad();
        const history = [...messages, userMsg].map((m) => ({
          role: m.role,
          content: m.text,
        }));
        const res = await fetch(agentEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages: history, sheet, scratchpad }),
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

              if (eventType === "text_delta") {
                updateAssistant(assistantId, (m) => ({ ...m, text: m.text + data.text }));
              } else if (eventType === "tool_call_start") {
                upsertActivity(assistantId, data.toolCallId, {
                  toolName: data.toolName,
                  state: "starting",
                });
              } else if (eventType === "tool_call") {
                upsertActivity(assistantId, data.toolCallId, {
                  toolName: data.toolName,
                  state: "running",
                  summary: summarizeInput(data.toolName, data.input),
                });
              } else if (eventType === "tool_result") {
                upsertActivity(assistantId, data.toolCallId, {
                  toolName: data.toolName,
                  state: "done",
                  result: summarizeOutput(data.output),
                });
              } else if (eventType === "write_cells") {
                onWriteCells(data.cells);
                setTurnStats((s) => ({ ...s, done: s.done + data.cells.length }));
              } else if (eventType === "cell_pending") {
                onCellPending(data.row, data.col, data.query ?? "");
                setTurnStats((s) => ({ ...s, pending: s.pending + 1 }));
              } else if (eventType === "cell_retrying") {
                onCellRetrying(
                  data.row,
                  data.col,
                  data.attempt,
                  data.max,
                  data.message ?? ""
                );
              } else if (eventType === "cell_result") {
                onCellResult(data.row, data.col, data.value);
                setTurnStats((s) => ({
                  ...s,
                  pending: Math.max(0, s.pending - 1),
                  done: s.done + 1,
                }));
              } else if (eventType === "cell_error") {
                onCellError(data.row, data.col, data.message);
                setTurnStats((s) => ({
                  ...s,
                  pending: Math.max(0, s.pending - 1),
                  errors: s.errors + 1,
                }));
              } else if (eventType === "subagent_event") {
                const { row, col, ...rest } = data;
                onSubAgentEvent(row, col, rest);
              } else if (eventType === "scratchpad_update") {
                onScratchpadUpdate(data.content ?? "");
              } else if (eventType === "error") {
                updateAssistant(assistantId, (m) => ({
                  ...m,
                  text: `Error: ${data.message}`,
                }));
              }
            }
          }
        }
      } catch (err) {
        updateAssistant(assistantId, (m) => ({ ...m, text: `Error: ${String(err)}` }));
      } finally {
        setIsLoading(false);
      }
    },
    [
      input,
      isLoading,
      messages,
      agentEndpoint,
      getSheetSnapshot,
      getScratchpad,
      onScratchpadUpdate,
      onWriteCells,
      onCellPending,
      onCellRetrying,
      onCellResult,
      onCellError,
      onSubAgentEvent,
      updateAssistant,
      upsertActivity,
    ]
  );

  return (
    <div className="flex-1 min-h-0 bg-white border border-[#dadce0] rounded-md shadow-sm flex flex-col overflow-hidden font-['Arial',sans-serif]">
      {/* Header */}
      <div className="h-9 flex items-center px-3 border-b border-[#e0e0e0] text-[13px] font-medium text-[#202124] shrink-0 gap-2">
        <span
          className={`w-2 h-2 rounded-full ${isLoading ? "bg-[#fbbc04] animate-pulse" : "bg-[#1a73e8]"}`}
        />
        <span>{assistantLabel}</span>
        {isLoading && (
          <span className="ml-auto text-[11px] text-[#5f6368] font-normal">working…</span>
        )}
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 space-y-2 bg-[#f8f9fa]">
        {messages.length === 0 && (
          <span className="text-[#5f6368] text-[12px]">
            {emptyStateText}
          </span>
        )}
        {messages.map((msg) => {
          if (msg.role === "user") {
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl px-3 py-2 text-[12px] whitespace-pre-wrap leading-snug bg-[#1a73e8] text-white">
                  {msg.text}
                </div>
              </div>
            );
          }
          const hasActivities = !!msg.activities && msg.activities.length > 0;
          const showSpinner = !msg.text && !hasActivities && isLoading;
          return (
            <div key={msg.id} className="flex justify-start">
              <div className="max-w-[90%] rounded-2xl px-3 py-2 text-[12px] leading-snug bg-white text-[#202124] border border-[#e0e0e0]">
                {hasActivities && (
                  <div className="space-y-1 mb-1.5">
                    {msg.activities!.map((a) => (
                      <ActivityRow key={a.toolCallId} activity={a} />
                    ))}
                  </div>
                )}
                {msg.text && (
                  <div className="whitespace-pre-wrap">{msg.text}</div>
                )}
                {showSpinner && <span className="animate-pulse text-[#5f6368]">thinking…</span>}
              </div>
            </div>
          );
        })}
      </div>

      {/* Live progress strip */}
      {isLoading && (turnStats.pending > 0 || turnStats.done > 0 || turnStats.errors > 0) && (
        <div className="shrink-0 border-t border-[#fde293] bg-[#fef7e0] px-3 py-1.5 text-[11px] text-[#b06000] flex items-center gap-3">
          {turnStats.pending > 0 && (
            <span className="flex items-center gap-1">
              <span className="inline-block w-2 h-2 rounded-full bg-[#fbbc04] animate-pulse" />
              {turnStats.pending} working
            </span>
          )}
          {turnStats.done > 0 && (
            <span className="text-[#1e8e3e]">✓ {turnStats.done} done</span>
          )}
          {turnStats.errors > 0 && (
            <span className="text-[#c5221f]">✕ {turnStats.errors} failed</span>
          )}
        </div>
      )}

      {/* Input */}
      <form onSubmit={handleSubmit} className="shrink-0 border-t border-[#e0e0e0] p-2 bg-white">
        <input
          ref={inputRef}
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={isLoading ? "Thinking…" : "Message the agent…"}
          disabled={isLoading}
          className="w-full bg-[#f1f3f4] text-[#202124] text-[13px] rounded-full px-4 py-2 outline-none border border-transparent focus:border-[#1a73e8] focus:bg-white placeholder-[#5f6368] disabled:opacity-50"
        />
      </form>
    </div>
  );
}

function ActivityRow({ activity }: { activity: Activity }) {
  const isStarting = activity.state === "starting";
  const isRunning = activity.state === "running";
  const isDone = activity.state === "done";

  const icon = isDone ? "✓" : isRunning ? "⟳" : "▸";
  const iconColor = isDone
    ? "text-[#1e8e3e]"
    : isRunning
      ? "text-[#1967d2]"
      : "text-[#5f6368]";
  const labelColor = isDone ? "text-[#202124]" : "text-[#202124]";

  return (
    <div className="flex items-start gap-2 text-[11px]">
      <span
        className={`${iconColor} font-mono mt-px shrink-0 ${isRunning ? "animate-spin inline-block" : ""}`}
        style={isRunning ? { width: "1ch", textAlign: "center" } : undefined}
      >
        {icon}
      </span>
      <div className="flex-1 min-w-0">
        <div className={labelColor}>
          <span className="font-medium">{toolLabel(activity.toolName)}</span>
          {activity.summary ? (
            <span className="text-[#5f6368]"> · {activity.summary}</span>
          ) : isStarting ? (
            <span className="text-[#5f6368] italic"> · composing…</span>
          ) : null}
        </div>
        {isDone && activity.result && (
          <div className="text-[#5f6368] mt-0.5 truncate" title={activity.result}>
            {activity.result}
          </div>
        )}
      </div>
    </div>
  );
}
