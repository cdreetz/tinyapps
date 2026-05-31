"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { VimFile, SubAgentEvent } from "./VimApp";

interface FilesSnapshot {
  [path: string]: string;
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

interface VimChatProps {
  getFilesSnapshot: () => FilesSnapshot;
  getScratchpad: () => string;
  onScratchpadUpdate: (content: string) => void;
  onFilePending: (path: string, role: string, spec: string) => void;
  onFileStreamStart: (path: string) => void;
  onFileDelta: (path: string, text: string) => void;
  onFileDone: (path: string, content: string) => void;
  onFileError: (path: string, message: string) => void;
  onFileRetrying: (path: string, attempt: number, max: number, message: string) => void;
  onSubAgentEvent: (path: string, event: Record<string, unknown>) => void;
  selectedFile: VimFile | null;
  selectedPath: string | null;
  submitRef?: React.MutableRefObject<((prompt: string) => void) | null>;
  active?: boolean;
}

function summarizeInput(toolName: string, input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const obj = input as Record<string, unknown>;
  if (toolName === "scratchpad_write") {
    const action = obj.action as string | undefined;
    const content = (obj.content as string | undefined) ?? "";
    const preview = content.length > 50 ? `${content.slice(0, 50)}…` : content;
    if (action === "clear") return "clear";
    return `${action ?? "write"}${preview ? ` · "${preview}"` : ""}`;
  }
  if (toolName === "write_files") {
    const files = (obj.files as Array<{ path: string }> | undefined) ?? [];
    const labels = files.slice(0, 3).map((f) => f.path).join(", ");
    return files.length === 0
      ? ""
      : files.length > 3
        ? `${files.length} files (${labels}, …)`
        : `${files.length} file${files.length === 1 ? "" : "s"} (${labels})`;
  }
  if (toolName === "dispatch_writers") {
    const writers = (obj.writers as Array<{ path: string }> | undefined) ?? [];
    const labels = writers.slice(0, 3).map((w) => w.path).join(", ");
    return writers.length === 0
      ? ""
      : writers.length > 3
        ? `${writers.length} writers (${labels}, …)`
        : `${writers.length} writer${writers.length === 1 ? "" : "s"} (${labels})`;
  }
  return "";
}

function summarizeOutput(output: unknown): string {
  if (typeof output === "string") return output;
  return "";
}

const TOOL_LABEL: Record<string, string> = {
  scratchpad_write: "spec",
  write_files: "write files",
  dispatch_writers: "dispatch",
};

function toolLabel(name: string): string {
  return TOOL_LABEL[name] ?? name;
}

export default function VimChat({
  getFilesSnapshot,
  getScratchpad,
  onScratchpadUpdate,
  onFilePending,
  onFileStreamStart,
  onFileDelta,
  onFileDone,
  onFileError,
  onFileRetrying,
  onSubAgentEvent,
  selectedFile,
  selectedPath,
  submitRef,
  active = false,
}: VimChatProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [turnStats, setTurnStats] = useState<TurnStats>({ pending: 0, done: 0, errors: 0 });
  const [traceTab, setTraceTab] = useState<"chat" | "trace">("chat");
  const scrollRef = useRef<HTMLDivElement>(null);
  const traceRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, turnStats]);

  const traceEvents: SubAgentEvent[] = useMemo(
    () => selectedFile?.subAgentEvents ?? [],
    [selectedFile],
  );

  useEffect(() => {
    if (traceRef.current) {
      traceRef.current.scrollTop = traceRef.current.scrollHeight;
    }
  }, [traceEvents]);

  const updateAssistant = useCallback(
    (assistantId: number, fn: (m: Message) => Message) => {
      setMessages((prev) => prev.map((m) => (m.id === assistantId ? fn(m) : m)));
    },
    [],
  );

  const upsertActivity = useCallback(
    (
      assistantId: number,
      toolCallId: string,
      patch: Partial<Activity> & { toolName: string },
    ) => {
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
    [updateAssistant],
  );

  const submitPrompt = useCallback(
    async (rawPrompt: string) => {
      const prompt = rawPrompt.trim();
      if (!prompt || isLoading) return;

      setInput("");
      setIsLoading(true);
      setTurnStats({ pending: 0, done: 0, errors: 0 });

      const userMsg: Message = { id: Date.now(), role: "user", text: prompt };
      setMessages((prev) => [...prev, userMsg]);

      const assistantId = Date.now() + 1;
      setMessages((prev) => [...prev, { id: assistantId, role: "assistant", text: "" }]);

      try {
        const files = getFilesSnapshot();
        const scratchpad = getScratchpad();
        const history = [...messages, userMsg].map((m) => ({
          role: m.role,
          content: m.text,
        }));
        const res = await fetch("/api/vim-agent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages: history, files, scratchpad }),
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
              } else if (eventType === "scratchpad_update") {
                onScratchpadUpdate(data.content ?? "");
              } else if (eventType === "file_pending") {
                onFilePending(data.path, data.role ?? "", data.spec ?? "");
                setTurnStats((s) => ({ ...s, pending: s.pending + 1 }));
              } else if (eventType === "file_stream_start") {
                onFileStreamStart(data.path);
              } else if (eventType === "file_delta") {
                onFileDelta(data.path, data.text);
              } else if (eventType === "file_done") {
                onFileDone(data.path, data.content ?? "");
                setTurnStats((s) => ({
                  ...s,
                  pending: Math.max(0, s.pending - 1),
                  done: s.done + 1,
                }));
              } else if (eventType === "file_error") {
                onFileError(data.path, data.message);
                setTurnStats((s) => ({
                  ...s,
                  pending: Math.max(0, s.pending - 1),
                  errors: s.errors + 1,
                }));
              } else if (eventType === "file_retrying") {
                onFileRetrying(data.path, data.attempt, data.max, data.message ?? "");
              } else if (eventType === "subagent_event") {
                const { path, ...rest } = data;
                onSubAgentEvent(path, rest);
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
      isLoading,
      messages,
      getFilesSnapshot,
      getScratchpad,
      onScratchpadUpdate,
      onFilePending,
      onFileStreamStart,
      onFileDelta,
      onFileDone,
      onFileError,
      onFileRetrying,
      onSubAgentEvent,
      updateAssistant,
      upsertActivity,
    ],
  );

  const handleSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      submitPrompt(input);
    },
    [submitPrompt, input],
  );

  useEffect(() => {
    if (submitRef) submitRef.current = submitPrompt;
    return () => {
      if (submitRef) submitRef.current = null;
    };
  }, [submitRef, submitPrompt]);

  const statusBg = active ? "bg-[#373b41]" : "bg-[#282a2e]";
  const statusFg = active ? "text-[#c5c8c6]" : "text-[#707880]";

  return (
    <div className="w-full h-full bg-[#1d1f21] flex flex-col overflow-hidden font-mono text-sm text-[#c5c8c6]">
      {traceTab === "chat" ? (
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-2 py-1 space-y-2">
          {messages.length === 0 && (
            <div className="text-[#707880]">
              describe a project; the agent drafts a spec and dispatches
              sub-agents to write each file in parallel.
            </div>
          )}
          {messages.map((msg) => {
            if (msg.role === "user") {
              return (
                <div key={msg.id} className="leading-snug whitespace-pre-wrap text-[#c5c8c6]">
                  <span className="text-[#707880]">user&gt; </span>
                  {msg.text}
                </div>
              );
            }
            const hasActivities = !!msg.activities && msg.activities.length > 0;
            const showSpinner = !msg.text && !hasActivities && isLoading;
            return (
              <div key={msg.id} className="leading-snug">
                {hasActivities && (
                  <div className="space-y-0.5 mb-1">
                    {msg.activities!.map((a) => (
                      <ActivityRow key={a.toolCallId} activity={a} />
                    ))}
                  </div>
                )}
                {msg.text && (
                  <div className="whitespace-pre-wrap text-[#c5c8c6]">{msg.text}</div>
                )}
                {showSpinner && (
                  <span className="text-[#707880] animate-pulse">…</span>
                )}
              </div>
            );
          })}

          {isLoading &&
            (turnStats.pending > 0 || turnStats.done > 0 || turnStats.errors > 0) && (
              <div className="text-xs text-[#707880] flex items-center gap-3">
                {turnStats.pending > 0 && (
                  <span className="text-[#de935f]">{turnStats.pending} writing</span>
                )}
                {turnStats.done > 0 && (
                  <span className="text-[#b5bd68]">{turnStats.done} done</span>
                )}
                {turnStats.errors > 0 && (
                  <span className="text-[#cc6666]">{turnStats.errors} failed</span>
                )}
              </div>
            )}
        </div>
      ) : (
        <div ref={traceRef} className="flex-1 overflow-y-auto px-2 py-1 space-y-1">
          {!selectedFile && (
            <span className="text-[#707880]">select a file to see its trace</span>
          )}
          {selectedFile && traceEvents.length === 0 && (
            <span className="text-[#707880]">no activity</span>
          )}
          {traceEvents.map((ev, i) => (
            <TraceRow key={i} ev={ev} />
          ))}
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="shrink-0 px-2 py-1 bg-[#1d1f21] flex items-center gap-1"
      >
        <span className="text-[#707880]">:</span>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={isLoading ? "" : "message"}
          disabled={isLoading}
          className="flex-1 bg-transparent text-[#c5c8c6] outline-none border-none placeholder-[#5c6370] disabled:opacity-50"
        />
      </form>

      <div
        className={`h-5 ${statusBg} ${statusFg} flex items-center justify-between px-2 text-xs shrink-0 gap-2`}
      >
        <div className="flex items-center gap-2">
          <button
            onClick={() => setTraceTab("chat")}
            className={traceTab === "chat" ? "font-bold" : "opacity-60"}
          >
            chat
          </button>
          <span className="opacity-50">|</span>
          <button
            onClick={() => setTraceTab("trace")}
            className={traceTab === "trace" ? "font-bold" : "opacity-60"}
          >
            trace
          </button>
          {selectedPath && traceTab === "trace" && (
            <span className="truncate text-[#707880]">{selectedPath}</span>
          )}
        </div>
        {isLoading && <span className="animate-pulse">…</span>}
      </div>
    </div>
  );
}

function ActivityRow({ activity }: { activity: Activity }) {
  const isStarting = activity.state === "starting";
  const isRunning = activity.state === "running";
  const isDone = activity.state === "done";

  const labelColor = isDone
    ? "text-[#b5bd68]"
    : isRunning
      ? "text-[#de935f]"
      : "text-[#707880]";

  return (
    <div className="flex items-start gap-2 text-xs">
      <span className={`${labelColor} shrink-0`}>{toolLabel(activity.toolName)}</span>
      <div className="flex-1 min-w-0 text-[#707880]">
        {activity.summary ?? (isStarting ? "…" : "")}
        {isDone && activity.result && (
          <div className="truncate" title={activity.result}>
            {activity.result}
          </div>
        )}
      </div>
    </div>
  );
}

function TraceRow({ ev }: { ev: SubAgentEvent }) {
  switch (ev.kind) {
    case "start":
      return (
        <div className="text-xs">
          <div className="text-[#81a2be]">dispatched{ev.role ? ` (${ev.role})` : ""}</div>
          {ev.spec && (
            <div className="text-[#707880] whitespace-pre-wrap pl-2">{ev.spec}</div>
          )}
        </div>
      );
    case "stream_start":
      return <div className="text-xs text-[#de935f]">streaming…</div>;
    case "text_delta":
      return <span className="text-[#c5c8c6] whitespace-pre-wrap text-xs">{ev.text}</span>;
    case "literal":
      return <div className="text-xs text-[#b5bd68]">literal write</div>;
    case "retry":
      return (
        <div className="text-xs text-[#de935f]">
          retry {ev.attempt}/{ev.max}
          {ev.message && <span className="text-[#707880]"> · {ev.message}</span>}
        </div>
      );
    case "done":
      return <div className="text-xs text-[#b5bd68]">done</div>;
    case "error":
      return (
        <div className="text-xs text-[#cc6666]">
          error: <span className="text-[#c5c8c6]">{ev.message}</span>
        </div>
      );
  }
}
