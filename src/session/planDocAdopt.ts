import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import {
  clipPlanDocSummary,
  isUnderPlanDocDir,
  planDocHeadingSummary,
  planDocRevision,
} from "./planDoc.js";
import type { SessionPlanDoc } from "./types.js";

export type AdoptPlanDocInput = {
  workspacePath: string;
  path: string;
  summary?: string;
  planDocSnapshot?: SessionPlanDoc | null;
  executionRequested?: boolean;
  signal?: AbortSignal;
};

export type AdoptPlanDocOutcome =
  | { ok: true; doc: SessionPlanDoc; content: string; revision: string }
  | {
      ok: false;
      reason: "aborted" | "invalid_arguments" | "not_found";
      message: string;
    };

export async function adoptPlanDocFromDisk(
  input: AdoptPlanDocInput,
): Promise<AdoptPlanDocOutcome> {
  if (input.signal?.aborted) {
    return { ok: false, reason: "aborted", message: "Cancelled." };
  }
  const workspacePath = input.workspacePath.trim();
  const rawPath = input.path.trim();
  if (!workspacePath || !rawPath) {
    return {
      ok: false,
      reason: "invalid_arguments",
      message: "A workspace and plan document path are required.",
    };
  }
  const workspaceAbs = resolve(workspacePath);
  const candidateAbs = isAbsolute(rawPath)
    ? resolve(rawPath)
    : resolve(workspaceAbs, rawPath);
  const lexicalRel = relative(workspaceAbs, candidateAbs);
  if (lexicalRel.startsWith("..") || isAbsolute(lexicalRel)) {
    return {
      ok: false,
      reason: "invalid_arguments",
      message: "The plan document must be inside the workspace.",
    };
  }
  if (!isUnderPlanDocDir(workspaceAbs, candidateAbs)) {
    return {
      ok: false,
      reason: "invalid_arguments",
      message: "The plan document must be under workspace/docs/plans/.",
    };
  }
  try {
    const [root, actual] = await Promise.all([
      realpath(workspaceAbs),
      realpath(candidateAbs),
    ]);
    const rel = relative(root, actual);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      return {
        ok: false,
        reason: "invalid_arguments",
        message: "The plan document resolves outside the workspace.",
      };
    }
    const content = await readFile(actual, "utf8");
    if (input.signal?.aborted) {
      return { ok: false, reason: "aborted", message: "Cancelled." };
    }
    if (!content.trim()) {
      return {
        ok: false,
        reason: "invalid_arguments",
        message: "The plan document is empty.",
      };
    }
    const revision = planDocRevision(content);
    const previous = input.planDocSnapshot;
    const unchanged =
      previous?.path === candidateAbs && previous.revision === revision;
    const explicitSummary =
      typeof input.summary === "string" && input.summary.trim()
        ? input.summary
        : undefined;
    const doc: SessionPlanDoc = {
      ...(unchanged ? previous : {}),
      path: candidateAbs,
      summary: clipPlanDocSummary(
        explicitSummary ?? planDocHeadingSummary(content) ?? "Existing plan document",
      ),
      updatedAt: Date.now(),
      revision,
      ...(input.executionRequested === true
        ? { executionRequestedRevision: revision }
        : {}),
    };
    return { ok: true, doc, content, revision };
  } catch (error) {
    return {
      ok: false,
      reason: "not_found",
      message: `Could not read plan document: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
