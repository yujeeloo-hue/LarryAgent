import { randomUUID } from "node:crypto";
import {
  clearComputerUseAxEvents,
  clearComputerUseContextEvents,
  getToolInvocation,
  insertComputerUseAxEvent,
  insertComputerUseContextEvent,
  insertToolInvocation,
  listActionableToolFailures,
  listComputerUseAxEvents,
  listComputerUseContextEvents,
  listToolInvocations,
  clearToolInvocations,
  summarizeActionableToolMetrics,
  summarizeComputerUseAxByApp,
  summarizeComputerUseAxEvents,
  summarizeComputerUseAxFallback,
  summarizeComputerUseContextInflation,
  summarizeToolInvocations,
  summarizeToolInvocationsByDay,
  type ActionableExceptionMatchers,
  type ActionableToolSummaryRow,
  type ComputerUseAxAppRow,
  type ComputerUseAxEventRecord,
  type ComputerUseAxFallbackRow,
  type ComputerUseAxQueryOptions,
  type ComputerUseAxSummaryRow,
  type ComputerUseContextEventRecord,
  type ComputerUseContextInflationSummary,
  type ListToolInvocationsOptions,
  type SessionDatabase,
  type ToolInvocationDailyRow,
  type ToolInvocationRecord,
  type ToolInvocationSummaryRow,
} from "../session/db/index.js";
import type {
  RecordToolInvocationInput,
  ToolInvocationScene,
} from "./types.js";
import { toolDocRevisionFor } from "./docRevision.js";

const SCENE_ARGS_MAX = 32_000;
const SCENE_RESULT_MAX = 32_000;
const SCENE_RAW_MAX = 32_000;
const SCENE_MESSAGE_MAX = 4_000;

let db: SessionDatabase | null = null;
let enabled = true;
const recordedListeners = new Set<(event: { name: string; status: ToolInvocationRecord["status"]; isMcp: boolean }) => void>();

export function onToolInvocationRecorded(
  listener: (event: { name: string; status: ToolInvocationRecord["status"]; isMcp: boolean }) => void,
): () => void {
  recordedListeners.add(listener);
  return () => recordedListeners.delete(listener);
}

export function getToolStatsDb(): SessionDatabase | null {
  return db;
}

export function configureToolStats(options: {
  db: SessionDatabase;
  enabled?: boolean;
}): void {
  db = options.db;
  if (typeof options.enabled === "boolean") {
    enabled = options.enabled;
  }
}

export function setToolStatsEnabled(value: boolean): void {
  enabled = value === true;
}

export function isToolStatsEnabled(): boolean {
  return enabled;
}

function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max)}…(+${value.length - max} chars)`;
}

function cappedArguments(
  args: ToolInvocationScene["arguments"],
): ToolInvocationScene["arguments"] {
  if (args === undefined) return undefined;
  try {
    const raw = JSON.stringify(args);
    if (raw.length <= SCENE_ARGS_MAX) return args;
    return {
      _truncated: true,
      preview: truncate(raw, SCENE_ARGS_MAX),
    } as ToolInvocationScene["arguments"];
  } catch {
    return {
      _error: "unserializable_arguments",
    } as ToolInvocationScene["arguments"];
  }
}

function buildSceneJson(
  scene: ToolInvocationScene | undefined,
): string | undefined {
  if (!scene) return undefined;
  const out: Record<string, unknown> = {};
  const args = cappedArguments(scene.arguments);
  if (args !== undefined) out.arguments = args;
  if (typeof scene.argumentsRaw === "string") {
    out.argumentsRaw = truncate(scene.argumentsRaw, SCENE_RAW_MAX);
  }
  if (typeof scene.resultText === "string") {
    out.resultText = truncate(scene.resultText, SCENE_RESULT_MAX);
  }
  if (typeof scene.errorMessage === "string") {
    out.errorMessage = truncate(scene.errorMessage, SCENE_MESSAGE_MAX);
  }
  if (typeof scene.hookMessage === "string") {
    out.hookMessage = truncate(scene.hookMessage, SCENE_MESSAGE_MAX);
  }
  if (
    scene.permissionLevel === 0 ||
    scene.permissionLevel === 1 ||
    scene.permissionLevel === 2
  ) {
    out.permissionLevel = scene.permissionLevel;
  }
  try {
    return JSON.stringify(out);
  } catch {
    return JSON.stringify({
      errorMessage: "Failed to serialize failure scene.",
    });
  }
}

export function recordToolInvocation(
  input: RecordToolInvocationInput & {
    isMcp: boolean;
    mcpServerId?: string;
  },
): void {
  if (!enabled || !db) return;
  try {
    const sceneJson =
      input.status === "success" ? undefined : buildSceneJson(input.scene);
    insertToolInvocation(db, {
      id: randomUUID(),
      sessionId: input.sessionId,
      ...(input.parentSessionId
        ? { parentSessionId: input.parentSessionId }
        : {}),
      ...(input.subagentId ? { subagentId: input.subagentId } : {}),
      toolCallId: input.toolCallId,
      name: input.name,
      isMcp: input.isMcp,
      ...(input.mcpServerId ? { mcpServerId: input.mcpServerId } : {}),
      status: input.status,
      reason: input.reason,
      ...(input.returnCode != null ? { returnCode: input.returnCode } : {}),
      startedAt: input.startedAt,
      durationMs: input.durationMs,
      docRevision:
        input.docRevision ??
        toolDocRevisionFor(db, input.name, input.toolDefinition),
      ...(sceneJson !== undefined ? { sceneJson } : {}),
      createdAt: Date.now(),
    });
    for (const listener of recordedListeners) {
      try {
        listener({ name: input.name, status: input.status, isMcp: input.isMcp });
      } catch {
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[tool-stats] record failed: ${message}`);
  }
}

export function getToolStatsSummary(options?: {
  sessionId?: string;
}): ToolInvocationSummaryRow[] {
  if (!db) return [];
  return summarizeToolInvocations(db, options ?? {});
}

export function getToolStatsDaily(options?: {
  name?: string;
  sessionId?: string;
}): ToolInvocationDailyRow[] {
  if (!db) return [];
  return summarizeToolInvocationsByDay(db, options ?? {});
}

export function listToolStatsInvocations(
  options?: ListToolInvocationsOptions,
): ToolInvocationRecord[] {
  if (!db) return [];
  return listToolInvocations(db, options);
}

export function getToolStatsInvocation(
  id: string,
): ToolInvocationRecord | null {
  if (!db) return null;
  return getToolInvocation(db, id);
}

export function resetToolStats(): number {
  if (!db) return 0;
  clearComputerUseAxEvents(db);
  clearComputerUseContextEvents(db);
  return clearToolInvocations(db);
}

export function recordComputerUseAxStats(
  input: Omit<ComputerUseAxEventRecord, "id" | "createdAt"> & { createdAt?: number },
): void {
  if (!enabled || !db) return;
  try {
    insertComputerUseAxEvent(db, {
      ...input,
      id: randomUUID(),
      createdAt: input.createdAt ?? Date.now(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[tool-stats] computer-use ax record failed: ${message}`);
  }
}

export function getComputerUseAxSummary(
  options?: ComputerUseAxQueryOptions,
): ComputerUseAxSummaryRow[] {
  if (!db) return [];
  return summarizeComputerUseAxEvents(db, options);
}

export function getComputerUseAxByApp(
  options?: ComputerUseAxQueryOptions & { limit?: number },
): ComputerUseAxAppRow[] {
  if (!db) return [];
  return summarizeComputerUseAxByApp(db, options);
}

export function getComputerUseAxFallback(
  options?: ComputerUseAxQueryOptions & { windowMs?: number },
): ComputerUseAxFallbackRow[] {
  if (!db) return [];
  return summarizeComputerUseAxFallback(db, options);
}

export function listComputerUseAxStatsEvents(
  options?: ComputerUseAxQueryOptions & { limit?: number; offset?: number },
): ComputerUseAxEventRecord[] {
  if (!db) return [];
  return listComputerUseAxEvents(db, options);
}

export function recordComputerUseContextStats(
  input: Omit<ComputerUseContextEventRecord, "id" | "createdAt"> & { createdAt?: number },
): void {
  if (!enabled || !db) return;
  try {
    insertComputerUseContextEvent(db, {
      ...input,
      id: randomUUID(),
      createdAt: input.createdAt ?? Date.now(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[tool-stats] computer-use context record failed: ${message}`);
  }
}

export function getComputerUseContextInflationSummary(
  options?: ComputerUseAxQueryOptions,
): ComputerUseContextInflationSummary {
  if (!db) {
    return {
      snapshots: [],
      nativeRefActions: [],
      wire: {
        turns: 0,
        avgRawAxTables: 0,
        avgKeptAxTables: 0,
        avgFoldedAxTables: 0,
        avgRawAxTokens: 0,
        avgWireAxTokens: 0,
        maxWireAxTokens: 0,
        avgSavedAxTokens: 0,
        totalRawAxTokens: 0,
        totalWireAxTokens: 0,
        totalSavedAxTokens: 0,
        foldingSavingsRate: 0,
        avgTotalWireTokens: 0,
        avgAxSharePct: 0,
        maxAxSharePct: 0,
      },
    };
  }
  return summarizeComputerUseContextInflation(db, options);
}

export function listComputerUseContextStatsEvents(
  options?: { sinceMs?: number; untilMs?: number; sessionId?: string; limit?: number; offset?: number },
): ComputerUseContextEventRecord[] {
  if (!db) return [];
  return listComputerUseContextEvents(db, options);
}

export function getActionableToolStats(options?: {
  sinceMs?: number;
  name?: string;
  docRevision?: number | "latest";
  exceptionActionableMatchers?: ActionableExceptionMatchers;
}): ActionableToolSummaryRow[] {
  if (!db) return [];
  return summarizeActionableToolMetrics(db, options);
}

export function listActionableToolStatsFailures(options: {
  name: string;
  docRevision?: number;
  sinceMs?: number;
  limit?: number;
  exceptionActionableMatchers?: ActionableExceptionMatchers;
}): ToolInvocationRecord[] {
  if (!db) return [];
  return listActionableToolFailures(db, options);
}
