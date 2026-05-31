"use client";

import { useEffect, useMemo, useState } from "react";
import type { VimFile } from "./VimApp";

interface FileTreeProps {
  files: Record<string, VimFile>;
  selectedPath: string | null;
  onSelect: (path: string) => void;
  active?: boolean;
}

interface TreeNode {
  name: string;
  path: string;
  isDir: boolean;
  children: TreeNode[];
  file?: VimFile;
}

function buildTree(files: Record<string, VimFile>): TreeNode {
  const root: TreeNode = { name: "", path: "", isDir: true, children: [] };
  const dirIndex = new Map<string, TreeNode>();
  dirIndex.set("", root);

  const sortedPaths = Object.keys(files).sort();
  for (const path of sortedPaths) {
    const parts = path.split("/").filter((p) => p.length > 0);
    let parentPath = "";
    let parent = root;
    for (let i = 0; i < parts.length; i++) {
      const isLast = i === parts.length - 1;
      const name = parts[i];
      const childPath = parentPath ? `${parentPath}/${name}` : name;
      if (isLast) {
        parent.children.push({
          name,
          path: childPath,
          isDir: false,
          children: [],
          file: files[path],
        });
      } else {
        let dir = dirIndex.get(childPath);
        if (!dir) {
          dir = { name, path: childPath, isDir: true, children: [] };
          dirIndex.set(childPath, dir);
          parent.children.push(dir);
        }
        parent = dir;
        parentPath = childPath;
      }
    }
  }

  // Sort: dirs first, then files; alphabetical within each.
  const sortRec = (node: TreeNode) => {
    node.children.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const c of node.children) if (c.isDir) sortRec(c);
  };
  sortRec(root);

  return root;
}

function StatusDot({ file }: { file?: VimFile }) {
  if (!file) return <span className="text-[#5c6370] shrink-0 w-3"> </span>;
  const s = file.status ?? "ready";
  if (s === "ready") {
    return <span className="text-[#5c6370] shrink-0 w-3"> </span>;
  }
  if (s === "streaming") {
    return <span className="text-[#de935f] shrink-0 w-3 animate-pulse">●</span>;
  }
  if (s === "pending") {
    return <span className="text-[#707880] shrink-0 w-3">○</span>;
  }
  if (s === "error") {
    return <span className="text-[#cc6666] shrink-0 w-3">✕</span>;
  }
  return null;
}

interface RowProps {
  node: TreeNode;
  depth: number;
  selectedPath: string | null;
  onSelect: (path: string) => void;
  expanded: Set<string>;
  toggle: (path: string) => void;
}

function Row({ node, depth, selectedPath, onSelect, expanded, toggle }: RowProps) {
  const isOpen = expanded.has(node.path);
  const isSelected = node.path === selectedPath;

  if (node.isDir) {
    return (
      <>
        <div
          onClick={() => toggle(node.path)}
          className="flex items-center gap-1 cursor-pointer hover:bg-[#282a2e] px-1 select-none text-[#c5c8c6]"
          style={{ paddingLeft: 4 + depth * 12 }}
        >
          <span className="text-[#707880] w-3 shrink-0">{isOpen ? "▾" : "▸"}</span>
          <span className="truncate">{node.name}/</span>
        </div>
        {isOpen &&
          node.children.map((c) => (
            <Row
              key={c.path}
              node={c}
              depth={depth + 1}
              selectedPath={selectedPath}
              onSelect={onSelect}
              expanded={expanded}
              toggle={toggle}
            />
          ))}
      </>
    );
  }

  return (
    <div
      onClick={() => onSelect(node.path)}
      className={`flex items-center gap-1 cursor-pointer px-1 select-none ${
        isSelected
          ? "bg-[#373b41] text-[#c5c8c6]"
          : "hover:bg-[#282a2e] text-[#c5c8c6]"
      }`}
      style={{ paddingLeft: 4 + depth * 12 + 16 }}
    >
      <StatusDot file={node.file} />
      <span className="truncate">{node.name}</span>
    </div>
  );
}

export default function FileTree({ files, selectedPath, onSelect, active = false }: FileTreeProps) {
  const tree = useMemo(() => buildTree(files), [files]);
  const allDirs = useMemo(() => {
    const dirs: string[] = [];
    const walk = (n: TreeNode) => {
      if (n.isDir && n.path) dirs.push(n.path);
      for (const c of n.children) walk(c);
    };
    walk(tree);
    return dirs;
  }, [tree]);

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(allDirs));

  // Auto-expand newly created directories.
  useEffect(() => {
    setExpanded((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const d of allDirs) {
        if (!next.has(d)) {
          next.add(d);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [allDirs]);

  const toggle = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const fileCount = Object.keys(files).length;

  const statusBg = active ? "bg-[#373b41]" : "bg-[#282a2e]";
  const statusFg = active ? "text-[#c5c8c6]" : "text-[#707880]";

  return (
    <div className="w-full h-full bg-[#1d1f21] flex flex-col overflow-hidden font-mono text-sm text-[#c5c8c6]">
      <div className="flex-1 overflow-y-auto py-1">
        {fileCount === 0 ? (
          <div className="px-2 py-1 text-[#707880]">no files</div>
        ) : (
          tree.children.map((c) => (
            <Row
              key={c.path}
              node={c}
              depth={0}
              selectedPath={selectedPath}
              onSelect={onSelect}
              expanded={expanded}
              toggle={toggle}
            />
          ))
        )}
      </div>
      <div className={`h-5 ${statusBg} ${statusFg} flex items-center justify-between px-2 text-xs shrink-0`}>
        <span>files</span>
        <span>{fileCount}</span>
      </div>
    </div>
  );
}
