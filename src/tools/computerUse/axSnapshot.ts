import { estimateTokensFromText } from "../../agent/estimateTokens.js";
import type { ComputerUseAxSource } from "../../session/db/computerUseAxRepository.js";
import type { TextPart } from "../../session/types.js";
import { countUsableUiElements, recordAxEvent } from "./axTelemetry.js";
import type { ComputerUseService } from "./service.js";
import type { AppInfo, AxSnapshotElement, AxWindowSnapshot, Rect } from "./types.js";

/**
 * TextPart.id used to attach a single-window compact AX element table to
 * Computer Use tool results. Used by messagesToOpenAi to fold older AX tables
 * out of the wire context while keeping the latest frame live.
 */
export const DESKTOP_AX_SNAPSHOT_PART_ID = "computer_use_ax_snapshot";

export const DEFAULT_OBSERVATION_MAX_AX_ELEMENTS = 100;
export const DEFAULT_OBSERVATION_AX_TIMEOUT_S = 0.25;

export type SingleWindowAxSummary = {
  table_id: string;
  elements: number;
  total_found: number;
  truncated: boolean;
  context_chars: number;
  context_tokens: number;
  duration_ms: number;
};

export type SingleWindowAxObservation = {
  part: TextPart;
  summary: SingleWindowAxSummary;
};

function shortRole(role: string): string {
  let r = role.trim();
  if (r.startsWith("AX") && r.length > 2) r = r.slice(2);
  if (r.endsWith("Control") && r.length > 7) r = r.slice(0, -7);
  return r || role;
}

function escapeQuote(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\s+/g, " ").trim();
}

function formatElementLine(el: AxSnapshotElement): string {
  const role = shortRole(el.role);
  const name = el.name ? `"${escapeQuote(el.name)}"` : "";
  const idPart =
    el.automation_id &&
    el.automation_id.length <= 48 &&
    el.automation_id.toLowerCase() !== el.name.toLowerCase()
      ? ` [id=${escapeQuote(el.automation_id)}]`
      : "";
  const valPart =
    !el.protected &&
    el.value &&
    el.value.trim().length > 0 &&
    el.value !== el.name
      ? ` = "${escapeQuote(el.value)}"`
      : "";
  const cx = Math.round(el.center.x);
  const cy = Math.round(el.center.y);
  const flags: string[] = [];
  if (el.focused) flags.push("focused");
  if (el.enabled === false) flags.push("disabled");
  if (el.protected) {
    flags.push(el.password_present ? "protected, password_present" : "protected");
  }
  const flagPart = flags.length > 0 ? ` [${flags.join(", ")}]` : "";
  return `#${el.id} ${role}${name ? ` ${name}` : ""}${idPart}${valPart} @(${cx},${cy})${flagPart}`;
}

export function formatCompactAxSnapshot(
  snapshot: AxWindowSnapshot,
  appLabel?: string,
): string {
  if (!snapshot.single_window || !snapshot.table_id || snapshot.elements.length === 0) {
    return "";
  }
  const headerParts: string[] = [
    "Single-Window AX Elements",
    `table=${snapshot.table_id}`,
  ];
  if (appLabel && appLabel.trim()) {
    headerParts.push(`app=${escapeQuote(appLabel).slice(0, 48)}`);
  }
  if (snapshot.window_title && snapshot.window_title.trim()) {
    headerParts.push(`window="${escapeQuote(snapshot.window_title).slice(0, 60)}"`);
  }
  const countLabel = snapshot.truncated
    ? `${snapshot.elements.length}/${snapshot.total_found} elements (truncated)`
    : `${snapshot.elements.length} elements`;
  headerParts.push(countLabel);
  headerParts.push("use ref={table_id,id} for native-first actions");

  const lines = [`[${headerParts.join(" | ")}]`];
  for (const el of snapshot.elements) {
    lines.push(formatElementLine(el));
  }
  return lines.join("\n");
}

export type BuildSingleWindowAxInput = {
  svc: ComputerUseService;
  pid: number;
  windowId?: string | undefined;
  windowTitle?: string | undefined;
  windowFrame: Rect;
  app?: AppInfo | { name?: string; bundle_id?: string } | string | number | undefined;
  source: ComputerUseAxSource;
  sessionId?: string | undefined;
  toolCallId?: string | undefined;
  signal?: AbortSignal | undefined;
  maxElements?: number | undefined;
  timeoutS?: number | undefined;
  baselineTokens?: number | undefined;
  imageBytes?: number | undefined;
  captureMs?: number | undefined;
  settleMs?: number | undefined;
};

/**
 * Captures a strictly single-window compact AX snapshot for the target window,
 * formats it as a tagged TextPart, and records context-inflation metrics into
 * the AX telemetry store. Never captures multi-window or full-screen trees.
 */
export async function buildSingleWindowAxObservation(
  input: BuildSingleWindowAxInput,
): Promise<SingleWindowAxObservation | null> {
  if (input.signal?.aborted) return null;
  if (!Number.isInteger(input.pid) || input.pid <= 0 || input.pid === process.pid) return null;
  if (input.windowFrame.width <= 0 || input.windowFrame.height <= 0) return null;

  const startedAt = performance.now();
  const snapshot = await input.svc.uiSnapshot({
    pid: input.pid,
    ...(input.windowId ? { windowId: input.windowId } : {}),
    ...(input.windowTitle ? { windowTitle: input.windowTitle } : {}),
    windowFrame: input.windowFrame,
    maxElements: input.maxElements ?? DEFAULT_OBSERVATION_MAX_AX_ELEMENTS,
    timeoutS: input.timeoutS ?? DEFAULT_OBSERVATION_AX_TIMEOUT_S,
  }, input.signal);

  if (!snapshot) return null;

  const durationMs = Math.max(0, Math.round(snapshot.duration_ms || (performance.now() - startedAt)));
  const appLabel =
    typeof input.app === "string"
      ? input.app
      : input.app && typeof input.app === "object"
        ? input.app.name
        : undefined;

  if (!snapshot.single_window || !snapshot.table_id || snapshot.elements.length === 0) {
    recordAxEvent({
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
      source: input.source,
      action: "snapshot",
      platform: input.svc.platform,
      app: input.app,
      hasWindowTitle: Boolean(input.windowTitle || snapshot.window_title),
      outcome: snapshot.truncated ? "empty_truncated" : "empty",
      matchCount: 0,
      usableCount: 0,
      visited: snapshot.visited,
      truncated: snapshot.truncated,
      durationMs,
      contextChars: 0,
      contextTokens: 0,
      ...(input.baselineTokens !== undefined ? { baselineTokens: input.baselineTokens } : {}),
      ...(input.imageBytes !== undefined ? { imageBytes: input.imageBytes } : {}),
      ...(input.captureMs !== undefined ? { captureMs: input.captureMs } : {}),
      ...(input.settleMs !== undefined ? { settleMs: input.settleMs } : {}),
    });
    return null;
  }

  const text = formatCompactAxSnapshot(snapshot, appLabel);
  if (!text) return null;

  const contextChars = text.length;
  const contextTokens = estimateTokensFromText(text);
  const usableCount = countUsableUiElements(snapshot.elements);

  recordAxEvent({
    sessionId: input.sessionId,
    toolCallId: input.toolCallId,
    source: input.source,
    action: "snapshot",
    platform: input.svc.platform,
    app: input.app,
    hasWindowTitle: Boolean(input.windowTitle || snapshot.window_title),
    outcome: snapshot.truncated ? "hit_truncated" : "hit",
    matchCount: snapshot.elements.length,
    usableCount,
    visited: snapshot.visited,
    truncated: snapshot.truncated,
    durationMs,
    contextChars,
    contextTokens,
    ...(input.baselineTokens !== undefined ? { baselineTokens: input.baselineTokens } : {}),
    ...(input.imageBytes !== undefined ? { imageBytes: input.imageBytes } : {}),
    ...(input.captureMs !== undefined ? { captureMs: input.captureMs } : {}),
    ...(input.settleMs !== undefined ? { settleMs: input.settleMs } : {}),
  });

  return {
    part: {
      type: "text",
      id: DESKTOP_AX_SNAPSHOT_PART_ID,
      text,
    },
    summary: {
      table_id: snapshot.table_id,
      elements: snapshot.elements.length,
      total_found: snapshot.total_found,
      truncated: snapshot.truncated,
      context_chars: contextChars,
      context_tokens: contextTokens,
      duration_ms: durationMs,
    },
  };
}
