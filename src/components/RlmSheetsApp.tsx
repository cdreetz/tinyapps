"use client";

import SheetsApp from "@/components/SheetsApp";

export default function RlmSheetsApp() {
  return (
    <SheetsApp
      agentEndpoint="/api/rlm-sheets-agent"
      assistantLabel="RLM"
      emptyStateText="Ask the RLM to fill in your spreadsheet…"
      title="Untitled RLM spreadsheet"
      subtitle="RLM"
    />
  );
}
