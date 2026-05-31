"use client";

import { useEffect, useState, useRef } from "react";

export interface TaskbarWindow {
  id: string;
  title: string;
  icon: string;
  active: boolean;
  minimized: boolean;
}

interface TaskbarProps {
  windows: TaskbarWindow[];
  onTaskClick: (id: string) => void;
  startMenuItems: { id: string; label: string; icon: string }[];
  onStartMenuOpen: (id: string) => void;
}

const RAISED =
  "inset -1px -1px 0 #000, inset 1px 1px 0 #dfdfdf, inset -2px -2px 0 #808080, inset 2px 2px 0 #fff";

const PRESSED =
  "inset 1px 1px 0 #000, inset -1px -1px 0 #dfdfdf, inset 2px 2px 0 #808080, inset -2px -2px 0 #fff";

export default function Taskbar({
  windows,
  onTaskClick,
  startMenuItems,
  onStartMenuOpen,
}: TaskbarProps) {
  const [now, setNow] = useState(() => new Date());
  const [startOpen, setStartOpen] = useState(false);
  const startBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!startOpen) return;
    const onDown = (e: globalThis.PointerEvent) => {
      const t = e.target as Node;
      if (
        startBtnRef.current?.contains(t) ||
        menuRef.current?.contains(t)
      ) {
        return;
      }
      setStartOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [startOpen]);

  const time = now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  return (
    <div
      className="absolute bottom-0 left-0 right-0 h-7 bg-[#c0c0c0] flex items-center px-0.5 gap-0.5 z-[10000]"
      style={{
        boxShadow: "inset 0 1px 0 #fff, inset 0 2px 0 #dfdfdf",
        fontFamily: '"MS Sans Serif", Tahoma, Geneva, sans-serif',
      }}
    >
      <button
        ref={startBtnRef}
        onClick={() => setStartOpen((v) => !v)}
        className="h-[22px] px-1.5 flex items-center gap-1 text-[12px] font-bold text-black"
        style={{
          boxShadow: startOpen ? PRESSED : RAISED,
          background: "#c0c0c0",
        }}
      >
        <span className="text-[14px] leading-none">⊞</span>
        <span>Start</span>
      </button>

      <div className="w-px h-5 mx-0.5" style={{ background: "#808080", boxShadow: "1px 0 0 #fff" }} />

      <div className="flex-1 flex items-center gap-0.5 min-w-0 overflow-hidden">
        {windows.map((w) => (
          <button
            key={w.id}
            onClick={() => onTaskClick(w.id)}
            className="h-[22px] px-2 flex items-center gap-1 text-[11px] text-black min-w-[120px] max-w-[160px]"
            style={{
              boxShadow: w.active && !w.minimized ? PRESSED : RAISED,
              background: "#c0c0c0",
            }}
          >
            <span className="text-[12px] leading-none shrink-0">{w.icon}</span>
            <span className="truncate">{w.title}</span>
          </button>
        ))}
      </div>

      <div
        className="h-[22px] px-2 flex items-center text-[11px] text-black"
        style={{
          boxShadow: "inset 1px 1px 0 #808080, inset -1px -1px 0 #fff",
        }}
      >
        {time}
      </div>

      {startOpen && (
        <div
          ref={menuRef}
          className="absolute bottom-7 left-0 w-56 bg-[#c0c0c0] flex"
          style={{ boxShadow: RAISED }}
        >
          <div
            className="w-6 flex items-end justify-center py-2"
            style={{
              background: "linear-gradient(to top, #0a246a, #4a6cb8)",
              writingMode: "vertical-rl",
              transform: "rotate(180deg)",
            }}
          >
            <span className="text-white text-[14px] font-bold tracking-wide">
              tinyOS
            </span>
          </div>
          <ul className="flex-1 py-1">
            {startMenuItems.map((item) => (
              <li key={item.id}>
                <button
                  onClick={() => {
                    setStartOpen(false);
                    onStartMenuOpen(item.id);
                  }}
                  className="w-full flex items-center gap-2 px-2 py-1 text-[12px] text-black hover:bg-[#0a246a] hover:text-white"
                >
                  <span className="text-[16px] leading-none">{item.icon}</span>
                  <span>{item.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
