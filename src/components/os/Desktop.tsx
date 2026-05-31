"use client";

import { ReactNode } from "react";

export interface DesktopIconDef {
  id: string;
  label: string;
  icon: string;
}

interface DesktopProps {
  icons: DesktopIconDef[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onOpen: (id: string) => void;
  onIconContextMenu: (id: string, x: number, y: number) => void;
  onBackgroundContextMenu: (x: number, y: number) => void;
  wallpaperUrl: string | null;
  children?: ReactNode;
}

export default function Desktop({
  icons,
  selectedId,
  onSelect,
  onOpen,
  onIconContextMenu,
  onBackgroundContextMenu,
  wallpaperUrl,
  children,
}: DesktopProps) {
  return (
    <div
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onSelect(null);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (e.target === e.currentTarget) {
          onBackgroundContextMenu(e.clientX, e.clientY);
        }
      }}
      className="absolute inset-0 bg-[#008080] bg-cover bg-center"
      style={{
        backgroundImage: wallpaperUrl ? `url(${wallpaperUrl})` : undefined,
        fontFamily: '"MS Sans Serif", Tahoma, Geneva, sans-serif',
      }}
    >
      <div className="absolute top-3 left-3 flex flex-col gap-3">
        {icons.map((icon) => (
          <DesktopIcon
            key={icon.id}
            icon={icon}
            selected={selectedId === icon.id}
            onSelect={() => onSelect(icon.id)}
            onOpen={() => onOpen(icon.id)}
            onContextMenu={(x, y) => onIconContextMenu(icon.id, x, y)}
          />
        ))}
      </div>
      {children}
    </div>
  );
}

function DesktopIcon({
  icon,
  selected,
  onSelect,
  onOpen,
  onContextMenu,
}: {
  icon: DesktopIconDef;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onContextMenu: (x: number, y: number) => void;
}) {
  return (
    <button
      onPointerDown={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onDoubleClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onSelect();
        onContextMenu(e.clientX, e.clientY);
      }}
      className="w-20 flex flex-col items-center gap-1 p-1 outline-none focus:outline-none cursor-default"
    >
      <div
        className={`w-12 h-12 flex items-center justify-center text-3xl ${
          selected ? "brightness-75" : ""
        }`}
        style={{
          filter: selected ? "drop-shadow(0 0 0 #fff)" : undefined,
        }}
      >
        {icon.icon}
      </div>
      <span
        className={`text-white text-[12px] text-center leading-tight px-1 ${
          selected ? "bg-[#0a246a] outline outline-1 outline-dotted outline-white" : ""
        }`}
        style={{ textShadow: "1px 1px 0 #000" }}
      >
        {icon.label}
      </span>
    </button>
  );
}
