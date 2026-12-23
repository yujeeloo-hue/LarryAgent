import { parseDemoConfirmToolCallId } from "./demoConfirm.js";

export type DemoCardValues = Record<string, string | number | boolean | null>;
export type DemoSubmitReceipt = { enqueued: boolean };
export type DemoSubmitHandler = (
  values: DemoCardValues,
  note?: string,
) => void | Promise<void | DemoSubmitReceipt>;
export type DemoSettled = { paramsJson: string; note?: string; enqueued?: boolean };
export type DemoCardState = {
  values: DemoCardValues;
  note: string;
  status?: "submitting" | "submitted" | "queued";
  error?: string;
  submittedJson?: string;
  pending?: Promise<void>;
  settledSeen?: boolean;
};

export function demoQueueFingerprint(texts: readonly string[]): string {
  return JSON.stringify(texts.filter((text) => typeof text === "string" && parseDemoConfirmToolCallId(text)));
}

export type DemoMessageLike = {
  role: string;
  parts: readonly Record<string, unknown>[];
};

function fileUriToRawPath(uriOrPath: string): string {
  const trimmed = uriOrPath.trim();
  if (!trimmed) return "";
  if (/^file:/i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const pathname = decodeURIComponent(url.pathname);
      if (url.hostname && url.hostname.toLowerCase() !== "localhost") {
        return `//${url.hostname}${pathname}`;
      }
      if (/^\/[A-Za-z]:(?:\/|$)/.test(pathname)) {
        return pathname.slice(1);
      }
      return pathname;
    } catch {
      return trimmed.replace(/^file:\/\//i, "");
    }
  }
  return trimmed;
}

export function normalizeDemoPreviewPathKey(pathOrUri: string): string | null {
  const raw = fileUriToRawPath(pathOrUri);
  if (!raw) return null;
  let normalized = raw.replace(/\\/g, "/");
  if (/^\/[A-Za-z]:(?:\/|$)/.test(normalized)) {
    normalized = normalized.slice(1);
  }
  let prefix = "";
  let rest = normalized;
  let caseInsensitive = false;
  if (normalized.startsWith("//")) {
    prefix = "//";
    rest = normalized.slice(2);
    caseInsensitive = true;
  } else if (/^[A-Za-z]:(?:\/|$)/.test(normalized)) {
    prefix = `${normalized.slice(0, 2).toLowerCase()}/`;
    rest = normalized.slice(2);
    caseInsensitive = true;
  } else if (normalized.startsWith("/")) {
    prefix = "/";
    rest = normalized.slice(1);
  }
  const segments: string[] = [];
  for (const segment of rest.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.length > 0 && segments[segments.length - 1] !== "..") {
        segments.pop();
      } else if (!prefix) {
        segments.push("..");
      }
      continue;
    }
    segments.push(segment);
  }
  const joined = `${prefix}${segments.join("/")}`;
  if (!joined || joined === "/" || joined === "//") return null;
  return caseInsensitive ? joined.toLowerCase() : joined;
}

function unwrapPresentDemoCall(
  name: string,
  args: unknown,
): { isDemo: boolean; args: unknown } {
  if (name === "present_demo") return { isDemo: true, args };
  if (
    name === "tool_call" &&
    args !== null &&
    typeof args === "object" &&
    !Array.isArray(args)
  ) {
    const record = args as Record<string, unknown>;
    if (
      record.name === "present_demo" &&
      record.arguments !== null &&
      typeof record.arguments === "object" &&
      !Array.isArray(record.arguments)
    ) {
      return { isDemo: true, args: record.arguments };
    }
  }
  return { isDemo: false, args };
}

export function demoPreviewPathKey(
  args: unknown,
  resultContent?: readonly Record<string, unknown>[],
): string | null {
  if (Array.isArray(resultContent)) {
    for (const part of resultContent) {
      if (
        part &&
        typeof part === "object" &&
        part.type === "attachment" &&
        typeof part.uri === "string" &&
        part.uri.trim()
      ) {
        const key = normalizeDemoPreviewPathKey(part.uri);
        if (key) return key;
      }
    }
  }
  if (args && typeof args === "object" && !Array.isArray(args)) {
    const path = (args as Record<string, unknown>).path;
    if (typeof path === "string" && path.trim()) {
      return normalizeDemoPreviewPathKey(path);
    }
  }
  return null;
}

export function canDemoCallSupersede(
  status: unknown,
  result?: { returnCode?: unknown } | null,
): boolean {
  if (result !== undefined && result !== null) {
    return result.returnCode === 0;
  }
  return status === "done" || status === "completed";
}

export function findSupersededDemoCallIds(
  messages: readonly DemoMessageLike[],
  options?: {
    newerDemoPathKeys?: ReadonlySet<string>;
  },
): Set<string> {
  const resultsByCallId = new Map<
    string,
    { returnCode: number; content: readonly Record<string, unknown>[] }
  >();
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "tool_result" && typeof part.toolCallId === "string") {
        resultsByCallId.set(part.toolCallId, {
          returnCode: typeof part.returnCode === "number" ? part.returnCode : 1,
          content: Array.isArray(part.content)
            ? (part.content as readonly Record<string, unknown>[])
            : [],
        });
      }
    }
  }

  type Entry = {
    id: string;
    pathKey: string;
    canSupersede: boolean;
  };
  const entries: Entry[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.parts) {
      if (
        part.type !== "tool_call" ||
        typeof part.id !== "string" ||
        !part.id ||
        typeof part.name !== "string"
      ) {
        continue;
      }
      const unwrapped = unwrapPresentDemoCall(part.name, part.arguments);
      if (!unwrapped.isDemo) continue;
      const result = resultsByCallId.get(part.id);
      const pathKey = demoPreviewPathKey(unwrapped.args, result?.content);
      if (!pathKey) continue;
      entries.push({
        id: part.id,
        pathKey,
        canSupersede: canDemoCallSupersede(part.status, result),
      });
    }
  }

  const latestSupersedingIndex = new Map<string, number>();
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (entry.canSupersede) {
      latestSupersedingIndex.set(entry.pathKey, i);
    }
  }

  const superseded = new Set<string>();
  const newerKeys = options?.newerDemoPathKeys;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (newerKeys?.has(entry.pathKey)) {
      superseded.add(entry.id);
      continue;
    }
    const latest = latestSupersedingIndex.get(entry.pathKey);
    if (latest !== undefined && i < latest) {
      superseded.add(entry.id);
    }
  }
  return superseded;
}

export function demoCardStateFor(
  states: Map<string, DemoCardState> | undefined,
  toolCallId: string,
  settled: DemoSettled | null,
): DemoCardState {
  let state = states?.get(toolCallId);
  if (!state) {
    state = { values: {}, note: "" };
    states?.set(toolCallId, state);
  }
  if (!settled && state.settledSeen && !state.pending && state.status !== "submitting") {
    delete state.status;
    delete state.submittedJson;
    delete state.settledSeen;
  }
  restoreDemoDecision(state, settled);
  return state;
}

export function restoreDemoDecision(state: DemoCardState, settled: DemoSettled | null): void {
  if (!settled) return;
  try {
    const values: unknown = JSON.parse(settled.paramsJson);
    if (values && typeof values === "object" && !Array.isArray(values)) {
      const restored: DemoCardValues = {};
      for (const [name, value] of Object.entries(values)) {
        if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number") {
          Object.defineProperty(restored, name, { value, enumerable: true, writable: true, configurable: true });
        }
      }
      state.values = restored;
    }
  } catch {  }
  state.note = settled.note ?? "";
  state.status = settled.enqueued ? "queued" : "submitted";
  state.submittedJson = settled.paramsJson;
  state.settledSeen = true;
  delete state.error;
}

export function submitDemoDecision(
  state: DemoCardState,
  values: DemoCardValues,
  note: string | undefined,
  submit: DemoSubmitHandler,
): Promise<void> | undefined {
  if (state.status) return state.pending;
  state.status = "submitting";
  delete state.error;
  const accepted = (receipt: void | DemoSubmitReceipt): void => {
    state.status = receipt?.enqueued ? "queued" : "submitted";
    state.submittedJson = JSON.stringify(values);
    delete state.pending;
  };
  const rejected = (error: unknown): void => {
    delete state.status;
    delete state.pending;
    state.error = error instanceof Error ? error.message : String(error);
  };
  try {
    const result = submit(values, note);
    if (result && typeof result.then === "function") {
      state.pending = result.then(accepted, rejected);
      return state.pending;
    }
    accepted(undefined);
  } catch (error) {
    rejected(error);
  }
  return undefined;
}
