"use client";

import { useEffect, useRef } from "react";

interface MessageBoxProps {
  title: string;
  body: string;
  icon?: string;
  onClose: () => void;
}

const RAISED =
  "inset -1px -1px 0 #000, inset 1px 1px 0 #dfdfdf, inset -2px -2px 0 #808080, inset 2px 2px 0 #fff";

const RAISED_BUTTON =
  "inset -1px -1px 0 #000, inset 1px 1px 0 #fff, inset -2px -2px 0 #808080, inset 2px 2px 0 #dfdfdf";

export default function MessageBox({ title, body, icon = "ℹ", onClose }: MessageBoxProps) {
  const okRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    okRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Enter") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="absolute inset-0 z-[30000] flex items-center justify-center"
      style={{ fontFamily: '"MS Sans Serif", Tahoma, Geneva, sans-serif' }}
    >
      <div className="absolute inset-0 bg-black/10" onPointerDown={onClose} />
      <div
        className="relative bg-[#c0c0c0] min-w-[340px] max-w-[520px] flex flex-col"
        style={{ boxShadow: RAISED }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center gap-1 px-1 py-0.5 mx-1 mt-1 text-white text-[12px] font-bold"
          style={{ background: "linear-gradient(to right, #0a246a, #a6caf0)" }}
        >
          <span className="flex-1 truncate">{title}</span>
          <button
            onClick={onClose}
            className="w-4 h-4 bg-[#c0c0c0] text-black text-[10px] flex items-center justify-center leading-none"
            style={{
              boxShadow: RAISED_BUTTON,
              fontFamily: 'Tahoma, "MS Sans Serif", sans-serif',
            }}
          >
            ✕
          </button>
        </div>

        <div className="px-5 py-4 flex gap-3 items-start">
          <div className="text-[32px] leading-none shrink-0 select-none">{icon}</div>
          <div className="text-[12px] text-black whitespace-pre-wrap flex-1 pt-0.5 leading-snug">
            {body}
          </div>
        </div>

        <div className="flex justify-center pb-3 pt-1">
          <button
            ref={okRef}
            onClick={onClose}
            className="min-w-[72px] h-6 bg-[#c0c0c0] text-black text-[12px] active:translate-x-px active:translate-y-px outline outline-1 outline-black"
            style={{ boxShadow: RAISED_BUTTON }}
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
}
