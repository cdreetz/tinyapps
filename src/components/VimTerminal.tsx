"use client";

import { useState, useEffect, useCallback, useRef } from "react";

type Mode = "normal" | "insert" | "command" | "visual";

interface CursorPos {
  row: number;
  col: number;
}

interface VimTerminalProps {
  lines: string[];
  onLinesChange: (lines: string[]) => void;
  path: string | null;
  locked?: boolean;
  onAiCommand?: (prompt: string) => void;
  active?: boolean;
  onModeChange?: (mode: string) => void;
  onCommandLineChange?: (text: string) => void;
  paneActive?: boolean;
}

export default function VimTerminal({
  lines,
  onLinesChange,
  path,
  locked = false,
  onAiCommand,
  active = true,
  onModeChange,
  onCommandLineChange,
  paneActive = true,
}: VimTerminalProps) {
  const [cursor, setCursor] = useState<CursorPos>({ row: 0, col: 0 });
  const [mode, setMode] = useState<Mode>("normal");
  const [commandBuffer, setCommandBuffer] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [visualStart, setVisualStart] = useState<CursorPos | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [viewTop, setViewTop] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const ROWS = 24;
  const COLS = 80;
  const VISIBLE = ROWS - 1;

  // Refs hold the LATEST in-flight values so rapid keystrokes don't read
  // stale state between parent re-renders (parent setState is async).
  const linesRef = useRef<string[]>(lines);
  linesRef.current = lines;
  const cursorRef = useRef<CursorPos>(cursor);
  cursorRef.current = cursor;

  const setCursorSync = useCallback(
    (next: CursorPos | ((prev: CursorPos) => CursorPos)) => {
      const value = typeof next === "function" ? next(cursorRef.current) : next;
      cursorRef.current = value;
      setCursor(value);
    },
    [],
  );

  // Whenever the underlying file changes (path switch or external write),
  // clamp the cursor so it stays inside the buffer.
  useEffect(() => {
    setCursorSync((prev) => {
      const r = Math.min(prev.row, Math.max(0, lines.length - 1));
      const lineLen = lines[r]?.length ?? 0;
      const c = Math.min(prev.col, Math.max(0, lineLen - 1));
      return { row: r, col: Math.max(0, c) };
    });
  }, [path, lines.length, setCursorSync]);

  // Reset viewport when switching files.
  useEffect(() => {
    setViewTop(0);
  }, [path]);

  // Surface mode + command buffer to the parent so the global ex-line can
  // render them like real vim's bottom row.
  useEffect(() => {
    onModeChange?.(mode);
  }, [mode, onModeChange]);
  useEffect(() => {
    if (mode === "command") {
      onCommandLineChange?.(`:${commandBuffer}`);
    } else if (statusMessage) {
      onCommandLineChange?.(statusMessage);
    } else {
      onCommandLineChange?.("");
    }
  }, [mode, commandBuffer, statusMessage, onCommandLineChange]);

  // Keep cursor in view (manual editing) or follow the tail (streaming).
  useEffect(() => {
    if (locked) {
      setViewTop(Math.max(0, lines.length - VISIBLE));
      return;
    }
    setViewTop((prev) => {
      if (cursor.row < prev) return cursor.row;
      if (cursor.row >= prev + VISIBLE) return cursor.row - VISIBLE + 1;
      return prev;
    });
  }, [cursor.row, lines.length, locked, VISIBLE]);

  const setLinesAndCursor = useCallback(
    (mutate: (ls: string[], cursor: CursorPos) => { ls: string[]; cursor: CursorPos }) => {
      // Read from refs — they reflect the latest in-flight value (set
      // synchronously below), so back-to-back keystrokes don't see stale
      // state while parent setState is in flight.
      const result = mutate(linesRef.current.slice(), cursorRef.current);
      // Clamp cursor to the just-mutated buffer to defend against any handler
      // that left r/c past the new line count or line length.
      const r = Math.min(Math.max(0, result.cursor.row), Math.max(0, result.ls.length - 1));
      const lineLen = result.ls[r]?.length ?? 0;
      const maxCol = mode === "insert" ? lineLen : Math.max(0, lineLen - 1);
      const c = Math.min(Math.max(0, result.cursor.col), maxCol);
      const safeCursor = { row: r, col: c };

      linesRef.current = result.ls;
      cursorRef.current = safeCursor;
      setCursor(safeCursor);
      onLinesChange(result.ls);
    },
    [mode, onLinesChange],
  );

  const clampCol = useCallback(
    (row: number, col: number, ls: string[], modeOverride?: Mode) => {
      const m = modeOverride ?? mode;
      const lineLen = ls[row]?.length ?? 0;
      const maxCol = m === "insert" ? lineLen : Math.max(0, lineLen - 1);
      return Math.min(col, maxCol);
    },
    [mode],
  );

  const flash = useCallback((msg: string) => {
    setStatusMessage(msg);
    setTimeout(() => setStatusMessage(""), 1500);
  }, []);

  const handleNormal = useCallback(
    (key: string) => {
      setLinesAndCursor((ls, cur) => {
        let r = cur.row;
        let c = cur.col;

        if (pendingKey === "d") {
          setPendingKey(null);
          if (key === "d") {
            if (ls.length === 1) {
              ls[0] = "";
              r = 0;
              c = 0;
            } else {
              ls.splice(r, 1);
              if (r >= ls.length) r = ls.length - 1;
              c = clampCol(r, 0, ls);
            }
            return { ls, cursor: { row: r, col: c } };
          }
          if (key === "w") {
            const line = ls[r];
            const before = line.slice(0, c);
            let rest = line.slice(c);
            rest = rest.replace(/^[\w]+\s*|^[^\w\s]+\s*|^\s+/, "");
            ls[r] = before + rest;
            c = clampCol(r, c, ls);
            return { ls, cursor: { row: r, col: c } };
          }
          return { ls, cursor: { row: r, col: c } };
        }

        switch (key) {
          case "h":
          case "ArrowLeft":
            c = Math.max(0, c - 1);
            break;
          case "j":
          case "ArrowDown":
            r = Math.min(ls.length - 1, r + 1);
            c = clampCol(r, c, ls);
            break;
          case "k":
          case "ArrowUp":
            r = Math.max(0, r - 1);
            c = clampCol(r, c, ls);
            break;
          case "l":
          case "ArrowRight":
            c = Math.min(Math.max(0, ls[r].length - 1), c + 1);
            break;
          case "0":
            c = 0;
            break;
          case "$":
            c = Math.max(0, ls[r].length - 1);
            break;
          case "^":
            c = ls[r].search(/\S/);
            if (c === -1) c = 0;
            break;
          case "w": {
            const line = ls[r];
            const after = line.slice(c + 1);
            const m = after.match(/(?:^[\w]*\s*|^[^\w\s]*\s*)(\S)?/);
            if (m && m.index !== undefined) {
              const offset = c + 1 + (m.index + m[0].length - (m[1] ? 1 : 0));
              if (offset < line.length) {
                c = offset;
              } else if (r < ls.length - 1) {
                r++;
                c = ls[r].search(/\S/);
                if (c === -1) c = 0;
              } else {
                c = Math.max(0, line.length - 1);
              }
            }
            break;
          }
          case "b": {
            if (c === 0 && r > 0) {
              r--;
              c = Math.max(0, ls[r].length - 1);
            } else {
              const before = ls[r].slice(0, c);
              const m = before.match(/(\S+)\s*$/);
              c = m ? m.index! : 0;
            }
            break;
          }
          case "G":
            r = ls.length - 1;
            c = clampCol(r, 0, ls);
            break;
          case "g":
            r = 0;
            c = clampCol(r, 0, ls);
            break;

          case "i":
            setMode("insert");
            break;
          case "I":
            setMode("insert");
            c = ls[r].search(/\S/);
            if (c === -1) c = 0;
            break;
          case "a":
            setMode("insert");
            c = Math.min(ls[r].length, c + 1);
            break;
          case "A":
            setMode("insert");
            c = ls[r].length;
            break;
          case "o":
            setMode("insert");
            ls.splice(r + 1, 0, "");
            r = r + 1;
            c = 0;
            break;
          case "O":
            setMode("insert");
            ls.splice(r, 0, "");
            c = 0;
            break;

          case "x":
            if (ls[r].length > 0) {
              ls[r] = ls[r].slice(0, c) + ls[r].slice(c + 1);
              c = clampCol(r, c, ls);
            }
            break;
          case "d":
            setPendingKey("d");
            break;
          case "D":
            ls[r] = ls[r].slice(0, c);
            c = clampCol(r, c, ls);
            break;
          case "J":
            if (r < ls.length - 1) {
              const trimmed = ls[r + 1].trimStart();
              ls[r] = ls[r] + (trimmed ? " " + trimmed : "");
              ls.splice(r + 1, 1);
            }
            break;

          case "v":
            setMode("visual");
            setVisualStart({ row: r, col: c });
            break;

          case ":":
            setMode("command");
            setCommandBuffer("");
            break;

          default:
            break;
        }

        return { ls, cursor: { row: r, col: c } };
      });
    },
    [setLinesAndCursor, clampCol, pendingKey],
  );

  const handleInsert = useCallback(
    (key: string) => {
      if (key === "Escape") {
        setMode("normal");
        setCursorSync((prev) => ({ ...prev, col: Math.max(0, prev.col - 1) }));
        return;
      }

      setLinesAndCursor((ls, cur) => {
        let r = cur.row;
        let c = cur.col;

        if (key === "Enter") {
          const before = ls[r].slice(0, c);
          const after = ls[r].slice(c);
          ls[r] = before;
          ls.splice(r + 1, 0, after);
          r++;
          c = 0;
        } else if (key === "Backspace") {
          if (c > 0) {
            ls[r] = ls[r].slice(0, c - 1) + ls[r].slice(c);
            c--;
          } else if (r > 0) {
            c = ls[r - 1].length;
            ls[r - 1] += ls[r];
            ls.splice(r, 1);
            r--;
          }
        } else if (key === "Tab") {
          ls[r] = ls[r].slice(0, c) + "  " + ls[r].slice(c);
          c += 2;
        } else if (key.length === 1) {
          ls[r] = ls[r].slice(0, c) + key + ls[r].slice(c);
          c++;
        }

        return { ls, cursor: { row: r, col: c } };
      });
    },
    [setLinesAndCursor],
  );

  const handleCommand = useCallback(
    (key: string) => {
      if (key === "Escape") {
        setMode("normal");
        setCommandBuffer("");
        return;
      }
      if (key === "Backspace") {
        if (commandBuffer.length === 0) {
          setMode("normal");
        } else {
          setCommandBuffer((prev) => prev.slice(0, -1));
        }
        return;
      }
      if (key === "Enter") {
        const cmd = commandBuffer.trim();
        if (cmd === "q" || cmd === "q!") {
          linesRef.current = [""];
          onLinesChange([""]);
          setCursorSync({ row: 0, col: 0 });
          flash("Buffer cleared");
        } else if (cmd === "w") {
          flash(`"${path ?? "[buffer]"}" ${lines.length}L written`);
        } else if (cmd === "wq") {
          flash(`"${path ?? "[buffer]"}" ${lines.length}L written`);
        } else if (/^\d+$/.test(cmd)) {
          const target = Math.min(parseInt(cmd) - 1, lines.length - 1);
          setCursorSync({ row: Math.max(0, target), col: 0 });
        } else if (cmd.startsWith("ai ")) {
          const prompt = cmd.slice(3).trim();
          if (prompt && onAiCommand) {
            onAiCommand(prompt);
            flash("Sent to agent");
          } else {
            flash("Usage: :ai <prompt>");
          }
        } else {
          flash(`E492: Not an editor command: ${cmd}`);
        }
        setMode("normal");
        setCommandBuffer("");
        return;
      }
      if (key.length === 1) {
        setCommandBuffer((prev) => prev + key);
      }
    },
    [commandBuffer, lines.length, flash, onAiCommand, onLinesChange, path],
  );

  const handleVisual = useCallback(
    (key: string) => {
      if (key === "Escape") {
        setMode("normal");
        setVisualStart(null);
        return;
      }

      setLinesAndCursor((ls, cur) => {
        let r = cur.row;
        let c = cur.col;

        switch (key) {
          case "h":
          case "ArrowLeft":
            c = Math.max(0, c - 1);
            break;
          case "j":
          case "ArrowDown":
            r = Math.min(ls.length - 1, r + 1);
            c = clampCol(r, c, ls);
            break;
          case "k":
          case "ArrowUp":
            r = Math.max(0, r - 1);
            c = clampCol(r, c, ls);
            break;
          case "l":
          case "ArrowRight":
            c = Math.min(Math.max(0, ls[r].length - 1), c + 1);
            break;
          case "d":
          case "x":
            if (visualStart) {
              const startR = Math.min(visualStart.row, r);
              const endR = Math.max(visualStart.row, r);
              ls.splice(startR, endR - startR + 1);
              if (ls.length === 0) ls.push("");
              r = Math.min(startR, ls.length - 1);
              c = clampCol(r, 0, ls);
            }
            setMode("normal");
            setVisualStart(null);
            break;
          default:
            break;
        }

        return { ls, cursor: { row: r, col: c } };
      });
    },
    [setLinesAndCursor, visualStart, clampCol],
  );

  useEffect(() => {
    if (!active) return;
    const handler = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey) return;
      // Allow typing into chat input etc.
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      e.preventDefault();

      // While locked (a sub-agent is streaming into this file) only allow
      // command-mode operations and mode switches that don't mutate the buffer.
      if (locked && (mode === "insert" || mode === "visual")) {
        if (e.key === "Escape") setMode("normal");
        return;
      }

      switch (mode) {
        case "normal":
          if (locked && ["i", "I", "a", "A", "o", "O", "x", "d", "D", "J"].includes(e.key)) return;
          handleNormal(e.key);
          break;
        case "insert":
          handleInsert(e.key);
          break;
        case "command":
          handleCommand(e.key);
          break;
        case "visual":
          handleVisual(e.key);
          break;
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [active, mode, locked, handleNormal, handleInsert, handleCommand, handleVisual]);

  useEffect(() => {
    containerRef.current?.focus();
  }, []);

  const isInVisualSelection = (row: number, col: number) => {
    if (mode !== "visual" || !visualStart) return false;
    const startR = Math.min(visualStart.row, cursor.row);
    const endR = Math.max(visualStart.row, cursor.row);
    const startC = startR === visualStart.row ? visualStart.col : cursor.col;
    const endC = endR === visualStart.row ? visualStart.col : cursor.col;
    if (row < startR || row > endR) return false;
    if (startR === endR) return col >= Math.min(startC, endC) && col <= Math.max(startC, endC);
    if (row === startR) return col >= startC;
    if (row === endR) return col <= endC;
    return true;
  };

  const renderLine = (line: string, rowIdx: number) => {
    const padded = line + " ".repeat(Math.max(0, COLS - line.length));
    const chars = padded.slice(0, COLS).split("");

    return chars.map((ch, colIdx) => {
      const isCursor = rowIdx === cursor.row && colIdx === cursor.col;
      const isVisual = isInVisualSelection(rowIdx, colIdx);

      let className = "";
      if (isCursor && paneActive) {
        className =
          mode === "insert"
            ? "border-l border-[#c5c8c6]"
            : "bg-[#c5c8c6] text-[#1d1f21]";
      } else if (isCursor && !paneActive) {
        className = "border border-[#707880]";
      } else if (isVisual) {
        className = "bg-[#373b41]";
      }

      return (
        <span key={colIdx} className={className}>
          {ch}
        </span>
      );
    });
  };

  const visibleStart = Math.min(viewTop, Math.max(0, lines.length - 1));
  const visibleLines = lines.slice(visibleStart, visibleStart + VISIBLE);
  const emptyRows = VISIBLE - visibleLines.length;

  const statusBg = paneActive ? "bg-[#373b41]" : "bg-[#282a2e]";
  const statusFg = paneActive ? "text-[#c5c8c6]" : "text-[#707880]";

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      className="w-full h-full bg-[#1d1f21] flex flex-col overflow-hidden font-mono text-sm outline-none text-[#c5c8c6]"
    >
      <div className="flex-1 overflow-hidden flex flex-col">
        {visibleLines.map((line, i) => {
          const rowIdx = visibleStart + i;
          return (
            <div key={rowIdx} className="flex whitespace-pre leading-[1.4]">
              <span className="w-10 text-right pr-2 text-[#5c6370] select-none shrink-0">
                {rowIdx + 1}
              </span>
              <span>{renderLine(line, rowIdx)}</span>
            </div>
          );
        })}
        {Array.from({ length: emptyRows }).map((_, i) => (
          <div key={`empty-${i}`} className="flex whitespace-pre leading-[1.4]">
            <span className="w-10 text-right pr-2 text-[#5c6370] select-none shrink-0">
              ~
            </span>
            <span></span>
          </div>
        ))}
      </div>

      {/* Per-pane status line */}
      <div
        className={`h-5 ${statusBg} ${statusFg} flex items-center justify-between px-2 text-xs shrink-0`}
      >
        <span className="truncate">
          {path ?? "[No Name]"}
          {locked && <span className="text-[#de935f]"> [writing]</span>}
        </span>
        <span className="ml-2 shrink-0">
          {cursor.row + 1},{cursor.col + 1}
        </span>
      </div>
    </div>
  );
}
