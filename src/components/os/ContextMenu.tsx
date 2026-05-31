"use client";

import { useEffect, useRef } from "react";

export interface ContextMenuItem {
  label: string;
  onClick: () => void;
  bold?: boolean;
  separator?: boolean;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

const RAISED =
  "inset -1px -1px 0 #000, inset 1px 1px 0 #dfdfdf, inset -2px -2px 0 #808080, inset 2px 2px 0 #fff";

export default function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: globalThis.PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      className="absolute z-[20000] bg-[#c0c0c0] py-0.5 min-w-[140px]"
      style={{
        left: x,
        top: y,
        boxShadow: RAISED,
        fontFamily: '"MS Sans Serif", Tahoma, Geneva, sans-serif',
      }}
    >
      {items.map((item, i) =>
        item.separator ? (
          <div
            key={`sep-${i}`}
            className="my-0.5 mx-1 h-px"
            style={{ background: "#808080", boxShadow: "0 1px 0 #fff" }}
          />
        ) : (
          <button
            key={i}
            onClick={() => {
              item.onClick();
              onClose();
            }}
            className={`w-full text-left px-5 py-0.5 text-[12px] text-black hover:bg-[#0a246a] hover:text-white ${
              item.bold ? "font-bold" : ""
            }`}
          >
            {item.label}
          </button>
        )
      )}
    </div>
  );
}
