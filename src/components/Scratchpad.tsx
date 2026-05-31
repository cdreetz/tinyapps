"use client";

interface ScratchpadProps {
  content: string;
  onChange: (next: string) => void;
}

export default function Scratchpad({ content, onChange }: ScratchpadProps) {
  const charCount = content.length;
  return (
    <div className="flex-1 min-h-0 bg-white border border-[#dadce0] rounded-md shadow-sm flex flex-col overflow-hidden font-['Arial',sans-serif]">
      <div className="h-9 flex items-center px-3 border-b border-[#e0e0e0] text-[13px] font-medium text-[#202124] shrink-0 gap-2">
        <span>Scratchpad</span>
        <span className="ml-auto text-[11px] text-[#5f6368] font-normal">
          {charCount === 0 ? "empty" : `${charCount} char${charCount === 1 ? "" : "s"}`}
        </span>
        {content && (
          <button
            type="button"
            onClick={() => onChange("")}
            className="text-[11px] text-[#5f6368] hover:text-[#c5221f] font-normal"
            title="Clear scratchpad"
          >
            clear
          </button>
        )}
      </div>
      <textarea
        value={content}
        onChange={(e) => onChange(e.target.value)}
        placeholder="The agent will write notes here. You can edit too."
        className="flex-1 p-3 text-[12px] text-[#202124] bg-[#f8f9fa] outline-none resize-none leading-snug placeholder-[#9aa0a6] font-['Arial',sans-serif]"
      />
    </div>
  );
}
