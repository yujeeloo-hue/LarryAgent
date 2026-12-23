import { t } from "../../../i18n/t.js";
export type AgentNavId =
  | "new-task"
  | "loop"
  | "search"
  | "tools"
  | "skills"
  | "graphs";

export type AgentNavItem = {
  id: AgentNavId;
  label: string;
};

export const AGENT_NAV_ITEMS: readonly AgentNavItem[] = [
  { id: "new-task", label: t("New Task") },
  { id: "loop", label: t("CoCo") },
  { id: "tools", label: t("Tools & Plugins") },
  { id: "skills", label: t("Skills") },
  { id: "graphs", label: t("Graphs") },
];

export type SessionListItem = {
  id: string;
  title: string;
  updatedAt: number;
  status?: string;
  progressText?: string;
  type?: "agent";
  messageCount?: number;
  workspaceId?: string;
  engine?: "larry" | "antigravity" | "cursor" | "codex";
  archived?: boolean;
  archivedAt?: number | null;
  source?: "app" | "subagent" | "loop" | "coco" | "coco_chat" | "coco_internal";
};

export type WorkspaceListItem = {
  id: string;
  name: string;
  path: string;
  origin?: "user" | "coco";
  updatedAt: number;
};
