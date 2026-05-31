"use client";

import { useState, useRef, useEffect, ReactNode, PointerEvent as RPointerEvent } from "react";

interface WindowProps {
  title: string;
  icon?: string;
  initialX: number;
  initialY: number;
  initialWidth: number;
  initialHeight: number;
  minWidth?: number;
  minHeight?: number;
  active: boolean;
  zIndex: number;
  hidden?: boolean;
  onFocus: () => void;
  onClose: () => void;
  onMinimize: () => void;
  children: ReactNode;
}

const RAISED_OUTER =
  "inset -1px -1px 0 #000, inset 1px 1px 0 #dfdfdf, inset -2px -2px 0 #808080, inset 2px 2px 0 #fff";

const RAISED_BUTTON =
  "inset -1px -1px 0 #000, inset 1px 1px 0 #fff, inset -2px -2px 0 #808080, inset 2px 2px 0 #dfdfdf";

export default function Window({
  title,
  icon,
  initialX,
  initialY,
  initialWidth,
  initialHeight,
  minWidth = 320,
  minHeight = 200,
  active,
  zIndex,
  hidden,
  onFocus,
  onClose,
  onMinimize,
  children,
}: WindowProps) {
  const [pos, setPos] = useState({ x: initialX, y: initialY });
  const [size, setSize] = useState({ w: initialWidth, h: initialHeight });
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const resizeRef = useRef<{ sx: number; sy: number; ow: number; oh: number } | null>(null);

  useEffect(() => {
    const onMove = (e: globalThis.PointerEvent) => {
      if (dragRef.current) {
        setPos({
          x: dragRef.current.ox + (e.clientX - dragRef.current.sx),
          y: Math.max(0, dragRef.current.oy + (e.clientY - dragRef.current.sy)),
        });
      } else if (resizeRef.current) {
        setSize({
          w: Math.max(minWidth, resizeRef.current.ow + (e.clientX - resizeRef.current.sx)),
          h: Math.max(minHeight, resizeRef.current.oh + (e.clientY - resizeRef.current.sy)),
        });
      }
    };
    const onUp = () => {
      dragRef.current = null;
      resizeRef.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [minWidth, minHeight]);

  const startDrag = (e: RPointerEvent) => {
    if ((e.target as HTMLElement).closest("[data-titlebar-button]")) return;
    onFocus();
    dragRef.current = { sx: e.clientX, sy: e.clientY, ox: pos.x, oy: pos.y };
  };

  const startResize = (e: RPointerEvent) => {
    e.stopPropagation();
    onFocus();
    resizeRef.current = { sx: e.clientX, sy: e.clientY, ow: size.w, oh: size.h };
  };

  return (
    <div
      onPointerDown={onFocus}
      style={{
        left: pos.x,
        top: pos.y,
        width: size.w,
        height: size.h,
        zIndex,
        display: hidden ? "none" : "flex",
        boxShadow: RAISED_OUTER,
        fontFamily: '"MS Sans Serif", Tahoma, Geneva, sans-serif',
      }}
      className="absolute bg-[#c0c0c0] flex-col select-none"
    >
      {/* Title bar */}
      <div
        onPointerDown={startDrag}
        onDoubleClick={() => {
          /* could maximize later */
        }}
        className="flex items-center gap-1 px-1 py-0.5 cursor-default mx-1 mt-1"
        style={{
          background: active
            ? "linear-gradient(to right, #0a246a, #a6caf0)"
            : "linear-gradient(to right, #7f7f7f, #b5b5b5)",
        }}
      >
        {icon && (
          <span className="text-[12px] leading-none mr-0.5 select-none">{icon}</span>
        )}
        <span className="flex-1 truncate text-white text-[12px] font-bold leading-none">
          {title}
        </span>
        <div className="flex gap-0.5">
          <TitleBarButton onClick={onMinimize} label="_" />
          <TitleBarButton onClick={onClose} label="✕" />
        </div>
      </div>

      {/* Content area with inset bevel */}
      <div
        className="flex-1 min-h-0 mx-1 mb-1 bg-[#c0c0c0] overflow-hidden relative"
        style={{
          boxShadow:
            "inset 1px 1px 0 #808080, inset -1px -1px 0 #fff, inset 2px 2px 0 #404040, inset -2px -2px 0 #dfdfdf",
        }}
      >
        <div className="absolute inset-[2px] overflow-hidden">{children}</div>
      </div>

      {/* Resize handle */}
      <div
        onPointerDown={startResize}
        className="absolute bottom-0 right-0 w-4 h-4 cursor-nwse-resize"
        style={{
          background:
            "linear-gradient(135deg, transparent 0 50%, #808080 50% 60%, transparent 60% 70%, #808080 70% 80%, transparent 80% 90%, #808080 90% 100%)",
        }}
      />
    </div>
  );
}

function TitleBarButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      data-titlebar-button
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClick}
      className="w-4 h-4 bg-[#c0c0c0] text-black text-[10px] flex items-center justify-center leading-none active:translate-x-px active:translate-y-px"
      style={{
        boxShadow: RAISED_BUTTON,
        fontFamily: 'Tahoma, "MS Sans Serif", sans-serif',
      }}
    >
      {label}
    </button>
  );
}
