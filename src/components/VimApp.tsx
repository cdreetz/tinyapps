"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import VimTerminal from "@/components/VimTerminal";
import FileTree from "@/components/FileTree";
import VimChat from "@/components/VimChat";

type ActivePane = "tree" | "editor" | "chat";

export type FileStatus = "pending" | "streaming" | "ready" | "error";

export type SubAgentEvent =
  | { kind: "start"; role?: string; spec?: string; t: number }
  | { kind: "stream_start"; t: number }
  | { kind: "text_delta"; text: string; t: number }
  | { kind: "literal"; t: number }
  | { kind: "retry"; attempt: number; max: number; message: string; t: number }
  | { kind: "done"; t: number }
  | { kind: "error"; message: string; t: number };

export interface VimFile {
  path: string;
  lines: string[];
  status: FileStatus;
  role?: string;
  spec?: string;
  errorMessage?: string;
  retryAttempt?: number;
  retryMax?: number;
  subAgentEvents?: SubAgentEvent[];
}

function appendDelta(prevLines: string[], text: string): string[] {
  if (text.length === 0) return prevLines;
  const out = prevLines.length === 0 ? [""] : prevLines.slice();
  const parts = text.split("\n");
  out[out.length - 1] = out[out.length - 1] + parts[0];
  for (let i = 1; i < parts.length; i++) out.push(parts[i]);
  return out;
}

function contentToLines(content: string): string[] {
  if (content.length === 0) return [""];
  return content.split("\n");
}

interface VimAppProps {
  active?: boolean;
}

export default function VimApp({ active = true }: VimAppProps) {
  const [files, setFiles] = useState<Record<string, VimFile>>({});
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [scratchpad, setScratchpad] = useState("");
  const [activePane, setActivePane] = useState<ActivePane>("editor");
  const [editorMode, setEditorMode] = useState<string>("normal");
  const [commandLine, setCommandLine] = useState<string>("");

  const filesRef = useRef(files);
  filesRef.current = files;
  const scratchpadRef = useRef(scratchpad);
  scratchpadRef.current = scratchpad;
  const selectedRef = useRef(selectedPath);
  selectedRef.current = selectedPath;
  const chatSubmitRef = useRef<((prompt: string) => void) | null>(null);

  const getFilesSnapshot = useCallback(() => {
    const snap: Record<string, string> = {};
    for (const [p, f] of Object.entries(filesRef.current)) {
      snap[p] = f.lines.join("\n");
    }
    return snap;
  }, []);

  const handleFilePending = useCallback(
    (path: string, role: string, spec: string) => {
      setFiles((prev) => {
        const existing = prev[path];
        return {
          ...prev,
          [path]: {
            path,
            lines: existing?.lines ?? [""],
            status: "pending",
            role: role || existing?.role,
            spec: spec || existing?.spec,
            subAgentEvents: existing?.subAgentEvents ?? [],
          },
        };
      });
      // Auto-select the first pending file if nothing selected.
      if (!selectedRef.current) {
        setSelectedPath(path);
      }
    },
    [],
  );

  const handleFileStreamStart = useCallback((path: string) => {
    setFiles((prev) => {
      const existing = prev[path];
      return {
        ...prev,
        [path]: {
          path,
          lines: [""],
          status: "streaming",
          role: existing?.role,
          spec: existing?.spec,
          subAgentEvents: existing?.subAgentEvents ?? [],
        },
      };
    });
    if (!selectedRef.current || filesRef.current[selectedRef.current]?.status === "ready") {
      setSelectedPath(path);
    }
  }, []);

  const handleFileDelta = useCallback((path: string, text: string) => {
    setFiles((prev) => {
      const existing = prev[path];
      if (!existing) {
        return {
          ...prev,
          [path]: {
            path,
            lines: appendDelta([""], text),
            status: "streaming",
            subAgentEvents: [],
          },
        };
      }
      return {
        ...prev,
        [path]: {
          ...existing,
          lines: appendDelta(existing.lines, text),
          status: "streaming",
        },
      };
    });
  }, []);

  const handleFileDone = useCallback((path: string, content: string) => {
    setFiles((prev) => {
      const existing = prev[path];
      return {
        ...prev,
        [path]: {
          path,
          lines: contentToLines(content),
          status: "ready",
          role: existing?.role,
          spec: existing?.spec,
          subAgentEvents: existing?.subAgentEvents ?? [],
        },
      };
    });
  }, []);

  const handleFileError = useCallback((path: string, message: string) => {
    setFiles((prev) => {
      const existing = prev[path];
      return {
        ...prev,
        [path]: {
          path,
          lines: existing?.lines ?? [""],
          status: "error",
          errorMessage: message,
          role: existing?.role,
          spec: existing?.spec,
          subAgentEvents: existing?.subAgentEvents ?? [],
        },
      };
    });
  }, []);

  const handleFileRetrying = useCallback(
    (path: string, attempt: number, max: number, message: string) => {
      setFiles((prev) => {
        const existing = prev[path];
        return {
          ...prev,
          [path]: {
            path,
            lines: existing?.lines ?? [""],
            status: "pending",
            retryAttempt: attempt,
            retryMax: max,
            errorMessage: message,
            role: existing?.role,
            spec: existing?.spec,
            subAgentEvents: existing?.subAgentEvents ?? [],
          },
        };
      });
    },
    [],
  );

  const handleSubAgentEvent = useCallback(
    (path: string, event: Record<string, unknown>) => {
      const ev = { ...event, t: Date.now() } as SubAgentEvent;
      setFiles((prev) => {
        const existing = prev[path];
        const base: VimFile = existing ?? {
          path,
          lines: [""],
          status: "pending",
          subAgentEvents: [],
        };
        return {
          ...prev,
          [path]: {
            ...base,
            subAgentEvents: [...(base.subAgentEvents ?? []), ev],
          },
        };
      });
    },
    [],
  );

  const handleLinesChange = useCallback((newLines: string[]) => {
    if (!selectedPath) return;
    setFiles((prev) => {
      const existing = prev[selectedPath];
      if (!existing) return prev;
      return {
        ...prev,
        [selectedPath]: { ...existing, lines: newLines },
      };
    });
  }, [selectedPath]);

  const handleAiCommand = useCallback((prompt: string) => {
    chatSubmitRef.current?.(prompt);
  }, []);

  const selectedFile = selectedPath ? files[selectedPath] ?? null : null;
  const selectedLines = useMemo(
    () => selectedFile?.lines ?? [""],
    [selectedFile],
  );
  const isStreaming = selectedFile?.status === "streaming";

  const exLine = useMemo(() => {
    if (commandLine) return commandLine;
    if (editorMode === "insert") return "-- INSERT --";
    if (editorMode === "visual") return "-- VISUAL --";
    if (editorMode === "command") return "";
    return "";
  }, [commandLine, editorMode]);

  return (
    <div className="h-full w-full flex flex-col bg-[#1d1f21] text-[#c5c8c6] font-mono text-sm overflow-hidden">
      {/* Three vsplits */}
      <div className="flex-1 min-h-0 flex">
        <div
          onClick={() => setActivePane("tree")}
          className="w-[18%] min-w-[180px] h-full flex flex-col shrink-0"
        >
          <FileTree
            files={files}
            selectedPath={selectedPath}
            onSelect={(p) => {
              setSelectedPath(p);
              setActivePane("editor");
            }}
            active={activePane === "tree"}
          />
        </div>
        <div className="w-px bg-[#373b41] shrink-0" />
        <div
          onClick={() => setActivePane("editor")}
          className="flex-1 min-w-0 h-full flex flex-col"
        >
          <VimTerminal
            active={active && activePane === "editor"}
            lines={selectedLines}
            onLinesChange={handleLinesChange}
            path={selectedPath}
            locked={isStreaming}
            onAiCommand={handleAiCommand}
            onModeChange={setEditorMode}
            onCommandLineChange={setCommandLine}
            paneActive={activePane === "editor"}
          />
        </div>
        <div className="w-px bg-[#373b41] shrink-0" />
        <div
          onClick={() => setActivePane("chat")}
          className="w-[28%] min-w-[280px] h-full flex flex-col shrink-0"
        >
          <VimChat
            getFilesSnapshot={getFilesSnapshot}
            getScratchpad={() => scratchpadRef.current}
            onScratchpadUpdate={setScratchpad}
            onFilePending={handleFilePending}
            onFileStreamStart={handleFileStreamStart}
            onFileDelta={handleFileDelta}
            onFileDone={handleFileDone}
            onFileError={handleFileError}
            onFileRetrying={handleFileRetrying}
            onSubAgentEvent={handleSubAgentEvent}
            selectedFile={selectedFile}
            selectedPath={selectedPath}
            submitRef={chatSubmitRef}
            active={activePane === "chat"}
          />
        </div>
      </div>

      {/* Global ex / command line — bottom row of the terminal */}
      <div className="h-5 shrink-0 px-2 flex items-center text-[#c5c8c6] bg-[#1d1f21]">
        <span className="whitespace-pre">{exLine}</span>
      </div>
    </div>
  );
}
