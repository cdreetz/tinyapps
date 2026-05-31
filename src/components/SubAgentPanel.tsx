"use client";

import { useEffect, useMemo, useRef } from "react";
import type { Cell, SubAgentEvent } from "./Spreadsheet";

interface SubAgentPanelProps {
  cell: Cell | null;
  cellLabel: string | null;
}

function colLabel(col: number): string {
  return String.fromCharCode(65 + col);
}

export function makeCellLabel(row: number, col: number): string {
  return `${colLabel(col)}${row + 1}`;
}

function formatToolResult(output: unknown): string {
  if (Array.isArray(output)) {
    return output
      .map((r, i) => {
        if (r && typeof r === "object" && "title" in r) {
          const obj = r as { title?: string; url?: string; text?: string };
          const text = (obj.text ?? "").slice(0, 200);
          return `${i + 1}. ${obj.title ?? "(untitled)"}\n   ${obj.url ?? ""}\n   ${text}${(obj.text ?? "").length > 200 ? "…" : ""}`;
        }
        return `${i + 1}. ${JSON.stringify(r)}`;
      })
      .join("\n\n");
  }
  if (output && typeof output === "object" && "stdout" in output) {
    const o = output as { exitCode?: number; stdout?: string };
    const head = o.exitCode != null ? `exit ${o.exitCode}\n` : "";
    return head + (o.stdout ?? "");
  }
  return JSON.stringify(output, null, 2);
}

export default function SubAgentPanel({ cell, cellLabel }: SubAgentPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const events: SubAgentEvent[] = useMemo(
    () => cell?.subAgentEvents ?? [],
    [cell],
  );

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [events]);

  const status = cell?.status ?? "ready";
  const statusBadge =
    status === "pending"
      ? { label: "working", color: "text-[#b06000] bg-[#fef7e0]" }
      : status === "error"
        ? { label: "error", color: "text-[#c5221f] bg-[#fce8e6]" }
        : { label: "ready", color: "text-[#1e8e3e] bg-[#e6f4ea]" };

  return (
    <div className="flex-1 min-h-0 bg-white border border-[#dadce0] rounded-md shadow-sm flex flex-col overflow-hidden font-['Arial',sans-serif] text-[12px]">
      {/* Header */}
      <div className="h-9 flex items-center px-3 border-b border-[#e0e0e0] text-[13px] font-medium text-[#202124] shrink-0 gap-2">
        <span>Sub-agent</span>
        {cellLabel && (
          <span className="text-[12px] text-[#1967d2] bg-[#e8f0fe] px-1.5 py-0.5 rounded">
            {cellLabel}
          </span>
        )}
        {cell && (
          <span className={`text-[11px] px-1.5 py-0.5 rounded ${statusBadge.color}`}>
            {statusBadge.label}
          </span>
        )}
      </div>

      {/* Content */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-2 space-y-2 bg-[#f8f9fa]">
        {!cell && (
          <span className="text-[#5f6368]">
            Click a cell to see its sub-agent trace.
          </span>
        )}
        {cell && events.length === 0 && (
          <span className="text-[#5f6368]">
            No sub-agent activity for this cell.
          </span>
        )}
        {events.map((ev, i) => (
          <SubAgentEventRow key={i} ev={ev} />
        ))}
      </div>
    </div>
  );
}

function SubAgentEventRow({ ev }: { ev: SubAgentEvent }) {
  switch (ev.kind) {
    case "retry":
      return (
        <div className="border-l-2 border-[#e8710a] pl-2 bg-white rounded-r px-2 py-1">
          <div className="text-[#e8710a] text-[11px] font-medium">
            ↻ retry {ev.attempt}/{ev.max}
          </div>
          {ev.message && (
            <div className="text-[#5f6368] text-[11px] mt-0.5">{ev.message}</div>
          )}
        </div>
      );
    case "start":
      return (
        <div className="border-l-2 border-[#9334e6] pl-2 bg-white rounded-r px-2 py-1">
          <div className="text-[#9334e6] text-[11px] font-medium">▸ dispatched</div>
          <div className="text-[#202124] whitespace-pre-wrap leading-snug">
            {ev.query}
          </div>
        </div>
      );
    case "tool_call": {
      const input = ev.input as { query?: string; code?: string } | undefined;
      const body = input?.code ?? input?.query ?? JSON.stringify(ev.input);
      return (
        <div className="border-l-2 border-[#1a73e8] pl-2 bg-white rounded-r px-2 py-1">
          <div className="text-[#1a73e8] text-[11px] font-medium">→ {ev.tool}</div>
          <pre className="text-[#202124] whitespace-pre-wrap leading-snug break-words font-['Arial',sans-serif]">
            {body}
          </pre>
        </div>
      );
    }
    case "tool_result":
      return (
        <div className="border-l-2 border-[#1e8e3e] pl-2 bg-white rounded-r px-2 py-1">
          <div className="text-[#1e8e3e] text-[11px] font-medium">← {ev.tool}</div>
          <pre className="text-[#5f6368] whitespace-pre-wrap break-words leading-snug font-['Arial',sans-serif]">
            {formatToolResult(ev.output)}
          </pre>
        </div>
      );
    case "text_delta":
      return (
        <span className="text-[#202124] whitespace-pre-wrap">{ev.text}</span>
      );
    case "done":
      return (
        <div className="border-l-2 border-[#1e8e3e] pl-2 bg-white rounded-r px-2 py-1">
          <div className="text-[#1e8e3e] text-[11px] font-medium">✓ done</div>
          <div className="text-[#202124]">{ev.value}</div>
        </div>
      );
    case "error":
      return (
        <div className="border-l-2 border-[#c5221f] pl-2 bg-white rounded-r px-2 py-1">
          <div className="text-[#c5221f] text-[11px] font-medium">✕ error</div>
          <div className="text-[#202124]">{ev.message}</div>
        </div>
      );
  }
}
