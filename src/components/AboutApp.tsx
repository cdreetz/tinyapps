"use client";

const ABOUT_TEXT = `i am a strong believer in building to learn.

doing research on agents and agent harnesses, without having ever worked on an agent harness, doesnt make sense to me.

so here are some applications that are powered by different flavors of agent harnesses.

1. vim, is an ai assisted version of vim. specialized to do 1 thing, write code and explain it to you.

2. sheets, is an ai assisted version of google sheets. this one can make you a sheet with basically any information on the web. powered by sub agents that can do independent research and return the value for any one cell.
`;

export default function AboutApp() {
  return (
    <div
      className="w-full h-full bg-white overflow-auto p-2 text-[13px] leading-[1.45] text-black whitespace-pre-wrap"
      style={{ fontFamily: '"Lucida Console", "Courier New", monospace' }}
    >
      {ABOUT_TEXT}
    </div>
  );
}
