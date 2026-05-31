"use client";

import { useEffect } from "react";

export type WallpaperId = "default" | "cat" | "moon";

export interface WallpaperOption {
  id: WallpaperId;
  label: string;
  preview: string;
}

interface SettingsDialogProps {
  wallpaper: WallpaperId;
  options: WallpaperOption[];
  onChange: (id: WallpaperId) => void;
  onClose: () => void;
}

const RAISED =
  "inset -1px -1px 0 #000, inset 1px 1px 0 #dfdfdf, inset -2px -2px 0 #808080, inset 2px 2px 0 #fff";

const RAISED_BUTTON =
  "inset -1px -1px 0 #000, inset 1px 1px 0 #fff, inset -2px -2px 0 #808080, inset 2px 2px 0 #dfdfdf";

const SUNKEN =
  "inset 1px 1px 0 #808080, inset -1px -1px 0 #fff, inset 2px 2px 0 #404040, inset -2px -2px 0 #dfdfdf";

export default function SettingsDialog({
  wallpaper,
  options,
  onChange,
  onClose,
}: SettingsDialogProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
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
        className="relative bg-[#c0c0c0] w-[420px] flex flex-col"
        style={{ boxShadow: RAISED }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center gap-1 px-1 py-0.5 mx-1 mt-1 text-white text-[12px] font-bold"
          style={{ background: "linear-gradient(to right, #0a246a, #a6caf0)" }}
        >
          <span className="text-[12px] leading-none mr-0.5">🖼</span>
          <span className="flex-1 truncate">Display Properties</span>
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

        <div className="px-3 py-3">
          <fieldset
            className="px-3 pb-3 pt-2"
            style={{
              border: "1px solid #808080",
              boxShadow: "inset 1px 1px 0 #fff, 1px 1px 0 #fff",
            }}
          >
            <legend className="px-1 text-[12px] text-black">Wallpaper</legend>
            <div className="flex gap-3">
              {options.map((opt) => {
                const selected = wallpaper === opt.id;
                return (
                  <button
                    key={opt.id}
                    onClick={() => onChange(opt.id)}
                    className="flex flex-col items-center gap-1 cursor-default"
                  >
                    <div
                      className="w-[96px] h-[64px] bg-cover bg-center"
                      style={{
                        backgroundImage:
                          opt.id === "default"
                            ? "linear-gradient(#008080,#008080)"
                            : `url(${opt.preview})`,
                        boxShadow: selected ? RAISED : SUNKEN,
                      }}
                    />
                    <span
                      className={`text-[12px] px-1 ${
                        selected
                          ? "bg-[#0a246a] text-white outline outline-1 outline-dotted outline-white"
                          : "text-black"
                      }`}
                    >
                      {opt.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </fieldset>
        </div>

        <div className="flex justify-end gap-2 px-3 pb-3">
          <button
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
