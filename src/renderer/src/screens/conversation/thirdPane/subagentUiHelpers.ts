import { CircleCheck, CircleSlash, CircleX } from "lucide";
import { t } from "../../../../../i18n/t.js";
import type {
  SubagentRunStatus,
  SubagentRunSummary,
} from "../../../../../session/subagentTypes.js";
import {
  createBgLucideIcon,
  formatBgDuration,
} from "./backgroundTaskUiHelpers.js";

export function isSubagentLive(status: SubagentRunStatus): boolean {
  return status === "queued" || status === "running";
}

export function isSubagentTerminal(status: SubagentRunStatus): boolean {
  return (
    status === "completed" || status === "error" || status === "cancelled"
  );
}

export function asSubagentRunStatus(value: unknown): SubagentRunStatus | null {
  if (
    value === "queued" ||
    value === "running" ||
    value === "completed" ||
    value === "error" ||
    value === "cancelled"
  ) {
    return value;
  }
  return null;
}

export function sortSubagentsForDisplay(
  runs: readonly SubagentRunSummary[],
): SubagentRunSummary[] {
  return [...runs].sort((a, b) => a.createdAt - b.createdAt);
}

export function formatSubagentMeta(
  run: Pick<SubagentRunSummary, "status" | "createdAt" | "updatedAt">,
  now = Date.now(),
): string {
  if (run.status === "error") return t("Failed");
  if (run.status === "cancelled") return t("Stopped");
  const end = isSubagentLive(run.status) ? now : Math.max(run.createdAt, run.updatedAt);
  return formatBgDuration(Math.max(0, end - run.createdAt));
}

export function createSubagentStatusGlyph(
  status: SubagentRunStatus,
  options: { pulse?: boolean } = {},
): HTMLSpanElement {
  const wrap = document.createElement("span");
  wrap.className = `tp-sa-status is-${status}`;
  wrap.setAttribute("aria-hidden", "true");
  if (isSubagentLive(status)) {
    const spinner = document.createElement("span");
    spinner.className =
      options.pulse === false ? "tp-bg-spinner is-static" : "tp-bg-spinner";
    wrap.append(spinner);
  } else if (status === "completed") {
    wrap.append(createBgLucideIcon(CircleCheck, 12));
  } else if (status === "error") {
    wrap.append(createBgLucideIcon(CircleX, 12));
  } else {
    wrap.append(createBgLucideIcon(CircleSlash, 12));
  }
  return wrap;
}
