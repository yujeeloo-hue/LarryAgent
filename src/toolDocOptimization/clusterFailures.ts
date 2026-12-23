import type { ToolInvocationRecord } from "../session/db/index.js";
import type { ToolInvocationScene } from "../toolStats/types.js";
import { isTransientInfraError } from "./eligibility.js";
import type { ToolFailureCluster, ToolFailureSample } from "./types.js";

const MAX_CLUSTERS = 5;
const MAX_SAMPLES_PER_CLUSTER = 3;
const MAX_ARGS_PREVIEW_CHARS = 360;
const MAX_ERROR_PREVIEW_CHARS = 320;

function parseScene(raw: string | undefined): ToolInvocationScene | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as ToolInvocationScene)
      : null;
  } catch {
    return null;
  }
}

export function redactSensitiveText(text: string): string {
  return text
    .replace(/\/Users\/[^/\s"'`]+/g, "<home>")
    .replace(/\/home\/[^/\s"'`]+/g, "<home>")
    .replace(/[A-Za-z]:\\Users\\[^\\\s"'`]+/g, "<home>")
    .replace(/\b(sk-[a-zA-Z0-9_-]{12,}|ghp_[a-zA-Z0-9]{16,}|Bearer\s+[A-Za-z0-9._-]{12,})\b/gi, "<redacted>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>");
}

export function normalizeErrorSignature(raw: string): string {
  const firstLine = raw.replace(/\r\n/g, "\n").split("\n")[0] ?? "";
  return redactSensitiveText(firstLine)
    .replace(/\/[^\s"'`:,)]+/g, "<path>")
    .replace(/\b[A-Za-z]:\\[^\s"'`:,)]+/g, "<path>")
    .replace(/"s\d+"/g, '"<step>"')
    .replace(/\bs\d+\b/g, "<step>")
    .replace(/\b\d+\b/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

function extractErrorText(record: ToolInvocationRecord, scene: ToolInvocationScene | null): string {
  const raw =
    (typeof scene?.errorMessage === "string" && scene.errorMessage.trim()) ||
    (typeof scene?.resultText === "string" && scene.resultText.trim()) ||
    `${record.status}:${record.reason}`;
  return raw;
}

function extractArgsPreview(scene: ToolInvocationScene | null): string {
  if (scene?.arguments !== undefined) {
    try {
      return clip(redactSensitiveText(JSON.stringify(scene.arguments)), MAX_ARGS_PREVIEW_CHARS);
    } catch {
    }
  }
  if (typeof scene?.argumentsRaw === "string" && scene.argumentsRaw.trim()) {
    return clip(redactSensitiveText(scene.argumentsRaw.trim()), MAX_ARGS_PREVIEW_CHARS);
  }
  return "{}";
}

export type FailureClusterSummary = {
  totalAnalyzed: number;
  transientFiltered: number;
  clusters: ToolFailureCluster[];
};

export function clusterToolFailures(
  records: ToolInvocationRecord[],
): FailureClusterSummary {
  let transientFiltered = 0;
  let totalAnalyzed = 0;

  type Bucket = {
    signature: string;
    status: string;
    reason: string;
    returnCode?: number;
    count: number;
    samples: ToolFailureSample[];
  };
  const buckets = new Map<string, Bucket>();

  for (const record of records) {
    const scene = parseScene(record.sceneJson);
    const errorText = extractErrorText(record, scene);
    if (isTransientInfraError(errorText)) {
      transientFiltered += 1;
      continue;
    }
    totalAnalyzed += 1;
    const signature = normalizeErrorSignature(errorText) || `${record.status}:${record.reason}`;
    const key = `${record.status}|${record.reason}|${record.returnCode ?? ""}|${signature}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        signature,
        status: record.status,
        reason: record.reason,
        ...(record.returnCode != null ? { returnCode: record.returnCode } : {}),
        count: 0,
        samples: [],
      };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.samples.length < MAX_SAMPLES_PER_CLUSTER) {
      bucket.samples.push({
        argumentsPreview: extractArgsPreview(scene),
        errorMessage: clip(redactSensitiveText(errorText), MAX_ERROR_PREVIEW_CHARS),
        status: record.status,
        reason: record.reason,
        ...(record.returnCode != null ? { returnCode: record.returnCode } : {}),
      });
    }
  }

  const sorted = [...buckets.values()]
    .sort((a, b) => b.count - a.count || a.signature.localeCompare(b.signature))
    .slice(0, MAX_CLUSTERS);

  return {
    totalAnalyzed,
    transientFiltered,
    clusters: sorted.map((b) => ({
      signature: b.signature,
      status: b.status,
      reason: b.reason,
      ...(b.returnCode != null ? { returnCode: b.returnCode } : {}),
      count: b.count,
      share: totalAnalyzed > 0 ? b.count / totalAnalyzed : 0,
      samples: b.samples,
    })),
  };
}
