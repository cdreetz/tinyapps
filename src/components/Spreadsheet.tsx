"use client";

import { useState, useRef, useCallback, useEffect } from "react";

type CellType = "text" | "number" | "formula";
type CellStatus = "ready" | "pending" | "retrying" | "error";

interface CellContent {
  raw: string;
  display: string;
}

interface CellMetadata {
  type: CellType;
  row: number;
  col: number;
}

type SubAgentEvent =
  | { kind: "start"; query: string; t: number }
  | { kind: "tool_call"; tool: string; input: unknown; t: number }
  | { kind: "tool_result"; tool: string; output: unknown; t: number }
  | { kind: "text_delta"; text: string; t: number }
  | { kind: "retry"; attempt: number; max: number; message: string; t: number }
  | { kind: "done"; value: string; t: number }
  | { kind: "error"; message: string; t: number };

interface Cell {
  content: CellContent;
  metadata: CellMetadata;
  status?: CellStatus;
  pendingQuery?: string;
  errorMessage?: string;
  retryAttempt?: number;
  retryMax?: number;
  subAgentEvents?: SubAgentEvent[];
}

const ROWS = 100;
const COLS = 26;
const ROW_HEIGHT = 22;
const ROW_HEADER_WIDTH = 46;

function colLabel(col: number): string {
  let s = "";
  let n = col;
  while (n >= 0) {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

function csvEscape(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function buildCsv(data: Record<string, Cell>): string {
  let maxRow = -1;
  let maxCol = -1;
  for (const cell of Object.values(data)) {
    if (cell.content.raw === "") continue;
    if (cell.metadata.row > maxRow) maxRow = cell.metadata.row;
    if (cell.metadata.col > maxCol) maxCol = cell.metadata.col;
  }
  if (maxRow < 0 || maxCol < 0) return "";
  const rows: string[] = [];
  for (let r = 0; r <= maxRow; r++) {
    const cols: string[] = [];
    for (let c = 0; c <= maxCol; c++) {
      const cell = data[cellKey(r, c)];
      cols.push(csvEscape(cell?.content.raw ?? ""));
    }
    rows.push(cols.join(","));
  }
  return rows.join("\n");
}

export type { Cell, CellType, CellStatus, CellContent, CellMetadata, SubAgentEvent };

export function cellKey(row: number, col: number) {
  return `${row}:${col}`;
}

interface SpreadsheetProps {
  data: Record<string, Cell>;
  onCellChange: (row: number, col: number, value: string) => void;
  onSelect?: (row: number, col: number) => void;
  title?: string;
  subtitle?: string;
}

const DEFAULT_COL_WIDTH = 100;
const MIN_COL_WIDTH = 40;

export default function Spreadsheet({
  data,
  onCellChange,
  onSelect,
  title = "Untitled spreadsheet",
  subtitle = "AI",
}: SpreadsheetProps) {
  const [selected, setSelected] = useState<{ row: number; col: number } | null>({ row: 0, col: 0 });
  const [editing, setEditing] = useState<{ row: number; col: number } | null>(null);
  const [colWidths, setColWidths] = useState<number[]>(() =>
    Array(COLS).fill(DEFAULT_COL_WIDTH),
  );
  const [formulaDraft, setFormulaDraft] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const formulaRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const startResize = useCallback(
    (col: number, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startWidth = colWidths[col];

      const onMove = (ev: MouseEvent) => {
        const next = Math.max(MIN_COL_WIDTH, startWidth + (ev.clientX - startX));
        setColWidths((prev) => {
          if (prev[col] === next) return prev;
          const w = prev.slice();
          w[col] = next;
          return w;
        });
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      };

      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [colWidths],
  );

  useEffect(() => {
    if (selected) onSelect?.(selected.row, selected.col);
  }, [selected, onSelect]);

  const handleCellClick = useCallback((row: number, col: number) => {
    setSelected({ row, col });
    setEditing(null);
    setFormulaDraft(null);
    gridRef.current?.focus();
  }, []);

  const handleCellDoubleClick = useCallback((row: number, col: number) => {
    setSelected({ row, col });
    setEditing({ row, col });
  }, []);

  const handleCellChange = useCallback(
    (row: number, col: number, value: string) => {
      onCellChange(row, col, value);
    },
    [onCellChange]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!selected) return;

      if (editing) {
        if (e.key === "Enter") {
          setEditing(null);
          setSelected({ row: Math.min(selected.row + 1, ROWS - 1), col: selected.col });
        } else if (e.key === "Tab") {
          e.preventDefault();
          setEditing(null);
          setSelected({ row: selected.row, col: Math.min(selected.col + 1, COLS - 1) });
        } else if (e.key === "Escape") {
          setEditing(null);
        }
        return;
      }

      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelected((s) => s ? { row: Math.max(s.row - 1, 0), col: s.col } : s);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelected((s) => s ? { row: Math.min(s.row + 1, ROWS - 1), col: s.col } : s);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setSelected((s) => s ? { row: s.row, col: Math.max(s.col - 1, 0) } : s);
      } else if (e.key === "ArrowRight" || e.key === "Tab") {
        e.preventDefault();
        setSelected((s) => s ? { row: s.row, col: Math.min(s.col + 1, COLS - 1) } : s);
      } else if (e.key === "Enter" || e.key === "F2") {
        e.preventDefault();
        setEditing(selected);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        handleCellChange(selected.row, selected.col, "");
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
        handleCellChange(selected.row, selected.col, "");
        setEditing(selected);
      }
    },
    [selected, editing, handleCellChange]
  );

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  const selectedCell = selected ? data[cellKey(selected.row, selected.col)] : null;
  const selectedRaw = selectedCell?.content.raw ?? "";
  const formulaValue = formulaDraft ?? selectedRaw;

  const commitFormula = useCallback(() => {
    if (selected && formulaDraft !== null) {
      handleCellChange(selected.row, selected.col, formulaDraft);
    }
    setFormulaDraft(null);
  }, [selected, formulaDraft, handleCellChange]);

  const downloadCsv = useCallback(() => {
    const csv = buildCsv(data);
    if (!csv) return;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    a.download = `sheet-${ts}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [data]);

  const hasContent = Object.values(data).some((c) => c.content.raw !== "");

  return (
    <div className="flex-1 h-full bg-white border border-[#dadce0] rounded-md shadow-sm flex flex-col overflow-hidden font-['Arial',sans-serif]">
      {/* Toolbar */}
      <div className="h-9 flex items-center px-3 gap-2 border-b border-[#e0e0e0] bg-white shrink-0">
        <span className="text-[13px] font-medium text-[#202124]">{title}</span>
        <span className="text-[11px] text-[#5f6368]">— {subtitle}</span>
        <div className="ml-auto flex items-center gap-2 text-[11px] text-[#5f6368]">
          <button
            type="button"
            onClick={downloadCsv}
            disabled={!hasContent}
            title={hasContent ? "Download as CSV" : "Sheet is empty"}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] text-[#1967d2] border border-[#1a73e8]/30 hover:bg-[#e8f0fe] disabled:opacity-40 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            Download CSV
          </button>
          <span className="px-2 py-0.5 rounded bg-[#e8f0fe] text-[#1967d2]">
            {ROWS} × {COLS}
          </span>
        </div>
      </div>

      {/* Formula bar */}
      <div className="h-8 flex items-stretch border-b border-[#e0e0e0] bg-white shrink-0">
        <div
          className="flex items-center justify-center text-[12px] text-[#202124] border-r border-[#e0e0e0] px-2 select-none"
          style={{ width: ROW_HEADER_WIDTH + 8, minWidth: ROW_HEADER_WIDTH + 8 }}
        >
          {selected ? `${colLabel(selected.col)}${selected.row + 1}` : ""}
        </div>
        <div className="flex items-center px-2 text-[#5f6368] text-[13px] italic select-none">
          fx
        </div>
        <input
          ref={formulaRef}
          type="text"
          value={formulaValue}
          onChange={(e) => setFormulaDraft(e.target.value)}
          onBlur={commitFormula}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              commitFormula();
              formulaRef.current?.blur();
            } else if (e.key === "Escape") {
              setFormulaDraft(null);
              formulaRef.current?.blur();
            }
          }}
          placeholder=""
          className="flex-1 px-2 text-[13px] text-[#202124] outline-none bg-white"
        />
      </div>

      {/* Grid */}
      <div
        ref={gridRef}
        className="flex-1 overflow-auto bg-[#f8f9fa] outline-none"
        onKeyDown={handleKeyDown}
        tabIndex={0}
      >
        <table className="border-collapse w-max bg-white" style={{ tableLayout: "fixed" }}>
          <colgroup>
            <col style={{ width: ROW_HEADER_WIDTH }} />
            {colWidths.map((w, c) => (
              <col key={c} style={{ width: w }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th
                className="sticky top-0 left-0 z-20 bg-[#f8f9fa] border-b border-r border-[#c0c0c0]"
                style={{ width: ROW_HEADER_WIDTH, minWidth: ROW_HEADER_WIDTH, height: ROW_HEIGHT }}
              />
              {Array.from({ length: COLS }, (_, c) => {
                const isColSelected = selected?.col === c;
                return (
                  <th
                    key={c}
                    style={{ width: colWidths[c], minWidth: colWidths[c], height: ROW_HEIGHT }}
                    className={`sticky top-0 z-10 border-b border-r text-[11px] text-center relative select-none font-normal ${
                      isColSelected
                        ? "bg-[#d3e3fd] text-[#1967d2] border-[#1a73e8]"
                        : "bg-[#f8f9fa] text-[#5f6368] border-[#c0c0c0]"
                    }`}
                  >
                    <span className="pointer-events-none">{colLabel(c)}</span>
                    <div
                      onMouseDown={(e) => startResize(c, e)}
                      onDoubleClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setColWidths((prev) => {
                          const w = prev.slice();
                          w[c] = DEFAULT_COL_WIDTH;
                          return w;
                        });
                      }}
                      title="Drag to resize, double-click to reset"
                      className="absolute top-0 right-0 h-full w-2 cursor-col-resize hover:bg-[#1a73e8] z-30"
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: ROWS }, (_, r) => {
              const isRowSelected = selected?.row === r;
              return (
                <tr key={r}>
                  <td
                    className={`sticky left-0 z-10 align-top pt-0.5 border-b border-r text-[11px] text-center select-none ${
                      isRowSelected
                        ? "bg-[#d3e3fd] text-[#1967d2] border-[#1a73e8]"
                        : "bg-[#f8f9fa] text-[#5f6368] border-[#c0c0c0]"
                    }`}
                    style={{ width: ROW_HEADER_WIDTH, minWidth: ROW_HEADER_WIDTH, minHeight: ROW_HEIGHT }}
                  >
                    {r + 1}
                  </td>
                  {Array.from({ length: COLS }, (_, c) => {
                    const isSelected = selected?.row === r && selected?.col === c;
                    const isEditing = editing?.row === r && editing?.col === c;
                    const cell = data[cellKey(r, c)];
                    const value = cell?.content.raw || "";
                    const display = cell?.content.display || "";
                    const status = cell?.status ?? "ready";
                    const cellType = cell?.metadata.type ?? "text";

                    let bgClass = "bg-white";
                    let textClass = "text-[#202124]";
                    if (status === "pending") {
                      bgClass = "bg-[#fef7e0]";
                      textClass = "text-[#b06000]";
                    } else if (status === "retrying") {
                      bgClass = "bg-[#fff4e5]";
                      textClass = "text-[#e8710a]";
                    } else if (status === "error") {
                      bgClass = "bg-[#fce8e6]";
                      textClass = "text-[#c5221f]";
                    }

                    const align = cellType === "number" ? "text-right" : "text-left";

                    return (
                      <td
                        key={c}
                        title={
                          status === "pending"
                            ? `Searching: ${cell?.pendingQuery ?? ""}`
                            : status === "retrying"
                              ? `Retry ${cell?.retryAttempt}/${cell?.retryMax}: ${cell?.errorMessage ?? ""}`
                              : status === "error"
                                ? cell?.errorMessage
                                : undefined
                        }
                        style={{ minHeight: ROW_HEIGHT }}
                        className={`relative align-top border-b border-r border-[#e0e0e0] text-[12px] px-1.5 py-0.5 cursor-cell ${bgClass}`}
                        onClick={() => handleCellClick(r, c)}
                        onDoubleClick={() => handleCellDoubleClick(r, c)}
                      >
                        {isEditing ? (
                          <input
                            ref={inputRef}
                            className="absolute inset-0 w-full h-full px-1.5 bg-white text-[#202124] outline-none text-[12px] border-2 border-[#1a73e8]"
                            value={value}
                            onChange={(e) => handleCellChange(r, c, e.target.value)}
                            onBlur={() => setEditing(null)}
                          />
                        ) : status === "pending" ? (
                          <span className={`${textClass} block animate-pulse truncate`}>
                            ⟳ searching…
                          </span>
                        ) : status === "retrying" ? (
                          <span className={`${textClass} block animate-pulse truncate`}>
                            ↻ retry {cell?.retryAttempt}/{cell?.retryMax}…
                          </span>
                        ) : status === "error" ? (
                          <span className={`${textClass} block truncate`}>
                            ⚠ error
                          </span>
                        ) : (
                          <span
                            className={`${textClass} ${align} block leading-[16px] whitespace-pre-wrap break-words`}
                          >
                            {display}
                          </span>
                        )}
                        {isSelected && !isEditing && (
                          <div className="pointer-events-none absolute inset-0 border-2 border-[#1a73e8] z-10" />
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Bottom status / sheet tabs */}
      <div className="h-7 flex items-center border-t border-[#e0e0e0] bg-white px-2 text-[11px] text-[#5f6368] shrink-0 gap-2">
        <div className="px-3 py-0.5 border-t-2 border-[#1a73e8] text-[#202124] font-medium">
          Sheet1
        </div>
        <div className="ml-auto">
          {selected ? `${colLabel(selected.col)}${selected.row + 1}` : "—"}
        </div>
      </div>
    </div>
  );
}
