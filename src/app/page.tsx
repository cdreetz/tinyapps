"use client";

import { useState, useCallback } from "react";
import VimApp from "@/components/VimApp";
import SheetsApp from "@/components/SheetsApp";
import RlmDemoApp from "@/components/RlmDemoApp";
import RlmSheetsApp from "@/components/RlmSheetsApp";
import AboutApp from "@/components/AboutApp";
import Window from "@/components/os/Window";
import Desktop, { DesktopIconDef } from "@/components/os/Desktop";
import Taskbar from "@/components/os/Taskbar";
import ContextMenu from "@/components/os/ContextMenu";
import MessageBox from "@/components/os/MessageBox";
import SettingsDialog, {
  WallpaperId,
  WallpaperOption,
} from "@/components/os/SettingsDialog";

type AppId = "vim" | "sheets" | "rlm" | "rlm-sheets" | "about";

const WALLPAPERS: WallpaperOption[] = [
  { id: "default", label: "(Default)", preview: "" },
  { id: "cat", label: "Cat", preview: "/wallpapers/cat.png" },
  { id: "moon", label: "Moon", preview: "/wallpapers/moon.png" },
];

function wallpaperUrl(id: WallpaperId): string | null {
  const opt = WALLPAPERS.find((w) => w.id === id);
  return opt && opt.preview ? opt.preview : null;
}

interface OpenWindow {
  id: AppId;
  z: number;
  minimized: boolean;
}

const APPS: Record<AppId, { title: string; icon: string; w: number; h: number; x: number; y: number }> = {
  vim: { title: "Vim.exe", icon: "📝", w: 760, h: 460, x: 120, y: 60 },
  sheets: { title: "Sheets.exe", icon: "📊", w: 880, h: 520, x: 220, y: 110 },
  rlm: { title: "RLM.exe", icon: "🧠", w: 980, h: 560, x: 180, y: 80 },
  "rlm-sheets": { title: "RLM Sheets.exe", icon: "🧮", w: 980, h: 560, x: 240, y: 120 },
  about: { title: "about.txt - Notepad", icon: "📄", w: 480, h: 360, x: 280, y: 140 },
};

const ICONS: DesktopIconDef[] = [
  { id: "vim", label: "Vim", icon: "📝" },
  { id: "sheets", label: "Sheets", icon: "📊" },
  { id: "about", label: "about.txt", icon: "📄" },
];

const START_MENU_APPS: DesktopIconDef[] = [
  { id: "vim", label: "Vim", icon: "📝" },
  { id: "sheets", label: "Sheets", icon: "📊" },
  { id: "rlm", label: "RLM", icon: "🧠" },
  { id: "rlm-sheets", label: "RLM Sheets", icon: "🧮" },
  { id: "about", label: "about.txt", icon: "📄" },
];

const APP_META: Record<AppId, { description: string; source: string }> = {
  vim: {
    description: `Vim.exe

An AI-assisted version of vim. Specialized to do one thing: write code and explain it to you.

In normal mode, type :ai <prompt> to invoke the agent.`,
    source: `Vim.exe — sources

Files:
  src/app/page.tsx
  src/components/VimApp.tsx
  src/components/VimTerminal.tsx
  src/components/ExplainPanel.tsx
  src/components/DebugPanel.tsx
  src/app/actions.ts

Harness: a single agent loop using the Vercel AI SDK. The agent calls a write_code tool that streams lines back into the editor, plus an explain tool that streams prose into the side panel.`,
  },
  sheets: {
    description: `Sheets.exe

An AI-assisted version of Google Sheets. Make a sheet with basically any information on the web.

Powered by sub-agents that can do independent research and return the value for any one cell.`,
    source: `Sheets.exe — sources

Files:
  src/app/sheets/page.tsx
  src/components/SheetsApp.tsx
  src/components/Spreadsheet.tsx
  src/components/SheetChat.tsx
  src/components/SubAgentPanel.tsx
  src/components/Scratchpad.tsx
  src/app/api/sheets-agent/route.ts

Harness: an orchestrator agent talks to the user and spawns one sub-agent per cell. Each sub-agent does its own web research and returns a single value back to the cell.`,
  },
  rlm: {
    description: `RLM.exe

A minimal Recursive Language Model demo. Give it a task and watch it write a Python program, execute inside Daytona, and recursively call itself from that program.`,
    source: `RLM.exe — sources

Files:
  src/app/rlm/page.tsx
  src/components/RlmDemoApp.tsx
  src/app/api/rlm-demo-agent/route.ts
  src/lib/rlm/daytona.ts
  src/lib/rlm/runtime.ts
  src/lib/rlm/host.ts

Harness: a top-level language model emits Python code. The Python program runs in a Daytona REPL with helpers like rlm(), llm(), search(), note(), remember(), and final(). Recursive calls generate and execute more Python in the same sandbox context.`,
  },
  "rlm-sheets": {
    description: `RLM Sheets.exe

The same spreadsheet interface as Sheets.exe, backed by an RLM runtime instead of direct per-cell sub-agents.`,
    source: `RLM Sheets.exe — sources

Files:
  src/app/rlm-sheets/page.tsx
  src/components/RlmSheetsApp.tsx
  src/components/SheetsApp.tsx
  src/components/SheetChat.tsx
  src/app/api/rlm-sheets-agent/route.ts
  src/lib/rlm/daytona.ts
  src/lib/rlm/runtime.ts
  src/lib/rlm/host.ts

Harness: the spreadsheet assistant writes a Python program against a sheet runtime. That program can read/write cells, search, call LLMs, and recursively call rlm() to decompose the task while cell updates stream back through the existing Sheets UI protocol.`,
  },
  about: {
    description: `about.txt

Just a text file. The README of this little OS.`,
    source: `about.txt — source

File: src/components/AboutApp.tsx

It's a static block of text. No agents involved.`,
  },
};

type ContextMenuState =
  | { kind: "icon"; iconId: AppId; x: number; y: number }
  | { kind: "background"; x: number; y: number };

interface DialogState {
  title: string;
  body: string;
  icon: string;
}

export default function OSPage() {
  const [openWindows, setOpenWindows] = useState<OpenWindow[]>([]);
  const [selectedIcon, setSelectedIcon] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [wallpaper, setWallpaper] = useState<WallpaperId>("default");
  const [settingsOpen, setSettingsOpen] = useState(false);

  const focusWindow = useCallback((id: AppId) => {
    setOpenWindows((ws) => {
      const maxZ = ws.reduce((m, w) => Math.max(m, w.z), 0);
      return ws.map((w) =>
        w.id === id ? { ...w, z: maxZ + 1, minimized: false } : w
      );
    });
  }, []);

  const openApp = useCallback((id: string) => {
    const appId = id as AppId;
    if (!APPS[appId]) return;
    setOpenWindows((ws) => {
      const maxZ = ws.reduce((m, w) => Math.max(m, w.z), 0);
      const existing = ws.find((w) => w.id === appId);
      if (existing) {
        return ws.map((w) =>
          w.id === appId ? { ...w, z: maxZ + 1, minimized: false } : w
        );
      }
      return [...ws, { id: appId, z: maxZ + 1, minimized: false }];
    });
  }, []);

  const closeWindow = useCallback((id: AppId) => {
    setOpenWindows((ws) => ws.filter((w) => w.id !== id));
  }, []);

  const minimizeWindow = useCallback((id: AppId) => {
    setOpenWindows((ws) =>
      ws.map((w) => (w.id === id ? { ...w, minimized: true } : w))
    );
  }, []);

  const handleTaskClick = useCallback(
    (id: string) => {
      const appId = id as AppId;
      const w = openWindows.find((x) => x.id === appId);
      if (!w) return;
      const isTop = w.z === Math.max(...openWindows.map((x) => x.z));
      if (!w.minimized && isTop) {
        minimizeWindow(appId);
      } else {
        focusWindow(appId);
      }
    },
    [openWindows, minimizeWindow, focusWindow]
  );

  const handleIconContextMenu = useCallback(
    (id: string, x: number, y: number) => {
      setContextMenu({ kind: "icon", iconId: id as AppId, x, y });
    },
    []
  );

  const handleBackgroundContextMenu = useCallback((x: number, y: number) => {
    setContextMenu({ kind: "background", x, y });
  }, []);

  const showInfo = useCallback((id: AppId) => {
    const meta = APPS[id];
    setDialog({
      title: `${meta.title} — Properties`,
      body: APP_META[id].description,
      icon: meta.icon,
    });
  }, []);

  const showSource = useCallback((id: AppId) => {
    const meta = APPS[id];
    setDialog({
      title: `${meta.title} — Source`,
      body: APP_META[id].source,
      icon: "📂",
    });
  }, []);

  const activeId =
    openWindows
      .filter((w) => !w.minimized)
      .reduce<OpenWindow | null>(
        (best, w) => (best === null || w.z > best.z ? w : best),
        null
      )?.id ?? null;

  return (
    <div
      className="absolute inset-0 overflow-hidden"
      style={{ fontFamily: '"MS Sans Serif", Tahoma, Geneva, sans-serif' }}
    >
      <Desktop
        icons={ICONS}
        selectedId={selectedIcon}
        onSelect={setSelectedIcon}
        onOpen={openApp}
        onIconContextMenu={handleIconContextMenu}
        onBackgroundContextMenu={handleBackgroundContextMenu}
        wallpaperUrl={wallpaperUrl(wallpaper)}
      >
        {openWindows.map((w) => {
          const meta = APPS[w.id];
          const isActive = activeId === w.id;
          return (
            <Window
              key={w.id}
              title={meta.title}
              icon={meta.icon}
              initialX={meta.x}
              initialY={meta.y}
              initialWidth={meta.w}
              initialHeight={meta.h}
              active={isActive}
              hidden={w.minimized}
              zIndex={100 + w.z}
              onFocus={() => focusWindow(w.id)}
              onClose={() => closeWindow(w.id)}
              onMinimize={() => minimizeWindow(w.id)}
            >
              {w.id === "vim" ? (
                <VimApp active={isActive} />
              ) : w.id === "sheets" ? (
                <SheetsApp />
              ) : w.id === "rlm" ? (
                <RlmDemoApp />
              ) : w.id === "rlm-sheets" ? (
                <RlmSheetsApp />
              ) : (
                <AboutApp />
              )}
            </Window>
          );
        })}
      </Desktop>

      <Taskbar
        windows={openWindows.map((w) => ({
          id: w.id,
          title: APPS[w.id].title,
          icon: APPS[w.id].icon,
          active: activeId === w.id,
          minimized: w.minimized,
        }))}
        onTaskClick={handleTaskClick}
        startMenuItems={START_MENU_APPS.map((i) => ({ id: i.id, label: i.label, icon: i.icon }))}
        onStartMenuOpen={openApp}
      />

      {contextMenu?.kind === "icon" && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          items={[
            {
              label: "Open",
              bold: true,
              onClick: () => openApp(contextMenu.iconId),
            },
            { separator: true, label: "", onClick: () => {} },
            {
              label: "Info",
              onClick: () => showInfo(contextMenu.iconId),
            },
            {
              label: "Source",
              onClick: () => showSource(contextMenu.iconId),
            },
          ]}
        />
      )}

      {contextMenu?.kind === "background" && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          items={[
            {
              label: "Settings",
              bold: true,
              onClick: () => setSettingsOpen(true),
            },
          ]}
        />
      )}

      {settingsOpen && (
        <SettingsDialog
          wallpaper={wallpaper}
          options={WALLPAPERS}
          onChange={setWallpaper}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {dialog && (
        <MessageBox
          title={dialog.title}
          body={dialog.body}
          icon={dialog.icon}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
