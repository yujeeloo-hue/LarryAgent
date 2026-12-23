import type { Session, TextPart } from "./types.js";

export type SubagentRole = "general" | "explore" | "worker";

export type SubagentRunStatus =
  | "queued"
  | "running"
  | "completed"
  | "error"
  | "cancelled";

export type SubagentStatusSnapshot = {
  id: string;
  batchId: string;
  name: string;
  role: SubagentRole;
  priority: number;
  status: SubagentRunStatus;
  progressText: string;
  parentToolCallId: string;
  summary?: string;
  errorMessage?: string;
};

export type SubagentTranscript = {
  run: SubagentStatusSnapshot & { createdAt: number; updatedAt: number };
  messages: Session["messages"];
};

export type SubagentRunSummary = SubagentStatusSnapshot & {
  createdAt: number;
  updatedAt: number;
};

export type SubagentTranscriptMessage = {
  role: string;
  text: string;
};

export type SubagentDetailSnapshot = SubagentStatusSnapshot & {
  prompt: string;
  messages: SubagentTranscriptMessage[];
};

function truncateTranscriptText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function buildSubagentTranscript(
  session: Pick<Session, "messages"> & Partial<Session>,
): SubagentTranscriptMessage[] {
  const out: SubagentTranscriptMessage[] = [];
  for (const message of session.messages) {
    const texts: string[] = [];
    for (const part of message.parts) {
      if (part.type === "text" && (part as TextPart).text.trim()) {
        texts.push((part as TextPart).text.trim());
      } else if (part.type === "tool_call") {
        texts.push(`[tool:${part.name}]`);
      } else if (part.type === "tool_result") {
        const body = part.content
          .filter((p): p is TextPart => p.type === "text")
          .map((p) => p.text)
          .join("\n")
          .trim();
        if (body) {
          texts.push(truncateTranscriptText(body, 500));
        }
      }
    }
    if (texts.length === 0) continue;
    out.push({
      role: message.role,
      text: texts.join("\n"),
    });
  }
  return out;
}
