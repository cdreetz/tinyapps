"use client";

import { useState, useCallback } from "react";
import Spreadsheet, {
  Cell,
  CellType,
  SubAgentEvent,
  cellKey,
} from "@/components/Spreadsheet";
import SheetChat from "@/components/SheetChat";
import SubAgentPanel, { makeCellLabel } from "@/components/SubAgentPanel";
import Scratchpad from "@/components/Scratchpad";

function colLetterToIndex(col: string): number {
  return col.toUpperCase().charCodeAt(0) - 65;
}

interface SheetsAppProps {
  agentEndpoint?: string;
  assistantLabel?: string;
  emptyStateText?: string;
  title?: string;
  subtitle?: string;
}

export default function SheetsApp({
  agentEndpoint,
  assistantLabel,
  emptyStateText,
  title,
  subtitle,
}: SheetsAppProps = {}) {
  const [data, setData] = useState<Record<string, Cell>>({});
  const [selected, setSelected] = useState<{ row: number; col: number } | null>(null);
  const [scratchpad, setScratchpad] = useState("");

  const handleCellChange = useCallback((row: number, col: number, value: string) => {
    setData((prev) => {
      const next = { ...prev };
      if (value === "") {
        delete next[cellKey(row, col)];
      } else {
        const type: CellType = value.startsWith("=")
          ? "formula"
          : isNaN(Number(value))
            ? "text"
            : "number";
        next[cellKey(row, col)] = {
          content: { raw: value, display: value },
          metadata: { type, row, col },
          status: "ready",
        };
      }
      return next;
    });
  }, []);

  const getSheetSnapshot = useCallback(() => {
    const snapshot: Record<string, string> = {};
    for (const [key, cell] of Object.entries(data)) {
      snapshot[key] = cell.content.raw;
    }
    return snapshot;
  }, [data]);

  const handleSelect = useCallback((row: number, col: number) => {
    setSelected({ row, col });
  }, []);

  const handleWriteCells = useCallback(
    (cells: { row: number; col: string; value: string }[]) => {
      for (const cell of cells) {
        const colIndex = colLetterToIndex(cell.col);
        const rowIndex = cell.row - 1;
        handleCellChange(rowIndex, colIndex, cell.value);
      }
    },
    [handleCellChange]
  );

  const handleCellPending = useCallback(
    (row: number, col: string, query: string) => {
      const colIndex = colLetterToIndex(col);
      const rowIndex = row - 1;
      setData((prev) => {
        const existing = prev[cellKey(rowIndex, colIndex)];
        return {
          ...prev,
          [cellKey(rowIndex, colIndex)]: {
            content: { raw: "", display: "" },
            metadata: { type: "text", row: rowIndex, col: colIndex },
            status: "pending",
            pendingQuery: query,
            subAgentEvents: existing?.subAgentEvents ?? [],
          },
        };
      });
    },
    []
  );

  const handleCellResult = useCallback(
    (row: number, col: string, value: string) => {
      const colIndex = colLetterToIndex(col);
      const rowIndex = row - 1;
      setData((prev) => {
        const existing = prev[cellKey(rowIndex, colIndex)];
        const type: CellType = isNaN(Number(value)) ? "text" : "number";
        return {
          ...prev,
          [cellKey(rowIndex, colIndex)]: {
            content: { raw: value, display: value },
            metadata: { type, row: rowIndex, col: colIndex },
            status: "ready",
            subAgentEvents: existing?.subAgentEvents,
          },
        };
      });
    },
    []
  );

  const handleCellError = useCallback(
    (row: number, col: string, message: string) => {
      const colIndex = colLetterToIndex(col);
      const rowIndex = row - 1;
      setData((prev) => {
        const existing = prev[cellKey(rowIndex, colIndex)];
        return {
          ...prev,
          [cellKey(rowIndex, colIndex)]: {
            content: { raw: "", display: "" },
            metadata: { type: "text", row: rowIndex, col: colIndex },
            status: "error",
            errorMessage: message,
            subAgentEvents: existing?.subAgentEvents,
          },
        };
      });
    },
    []
  );

  const handleCellRetrying = useCallback(
    (row: number, col: string, attempt: number, max: number, message: string) => {
      const colIndex = colLetterToIndex(col);
      const rowIndex = row - 1;
      setData((prev) => {
        const existing = prev[cellKey(rowIndex, colIndex)];
        return {
          ...prev,
          [cellKey(rowIndex, colIndex)]: {
            content: { raw: "", display: "" },
            metadata: { type: "text", row: rowIndex, col: colIndex },
            status: "retrying",
            retryAttempt: attempt,
            retryMax: max,
            errorMessage: message,
            pendingQuery: existing?.pendingQuery,
            subAgentEvents: existing?.subAgentEvents,
          },
        };
      });
    },
    []
  );

  const handleSubAgentEvent = useCallback(
    (row: number, col: string, event: Record<string, unknown>) => {
      const colIndex = colLetterToIndex(col);
      const rowIndex = row - 1;
      const ev = { ...event, t: Date.now() } as SubAgentEvent;

      setData((prev) => {
        const key = cellKey(rowIndex, colIndex);
        const existing = prev[key] ?? {
          content: { raw: "", display: "" },
          metadata: { type: "text" as CellType, row: rowIndex, col: colIndex },
          status: "pending" as const,
        };
        return {
          ...prev,
          [key]: {
            ...existing,
            subAgentEvents: [...(existing.subAgentEvents ?? []), ev],
          },
        };
      });
    },
    []
  );

  const selectedCell = selected ? data[cellKey(selected.row, selected.col)] ?? null : null;
  const selectedLabel = selected ? makeCellLabel(selected.row, selected.col) : null;

  return (
    <div className="h-full w-full flex bg-[#f1f3f4] p-2 gap-2 overflow-hidden">
      <Spreadsheet
        data={data}
        onCellChange={handleCellChange}
        onSelect={handleSelect}
        title={title}
        subtitle={subtitle}
      />
      <div className="w-[380px] h-full flex flex-col gap-2 shrink-0">
        <SheetChat
          agentEndpoint={agentEndpoint}
          assistantLabel={assistantLabel}
          emptyStateText={emptyStateText}
          getSheetSnapshot={getSheetSnapshot}
          getScratchpad={() => scratchpad}
          onScratchpadUpdate={setScratchpad}
          onWriteCells={handleWriteCells}
          onCellPending={handleCellPending}
          onCellRetrying={handleCellRetrying}
          onCellResult={handleCellResult}
          onCellError={handleCellError}
          onSubAgentEvent={handleSubAgentEvent}
        />
        <Scratchpad content={scratchpad} onChange={setScratchpad} />
        <SubAgentPanel cell={selectedCell} cellLabel={selectedLabel} />
      </div>
    </div>
  );
}
