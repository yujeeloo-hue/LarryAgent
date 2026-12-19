import type { DapStackFrame, DapStoppedEvent } from "./dapTypes.js";

const BENIGN_EXCEPTIONS: ReadonlyArray<{ code: string; label: string }> = [
  { code: "0x406d1388", label: "thread name" },
  { code: "0x40010006", label: "debug output" },
  { code: "0x4001000a", label: "debug output" },
];

const NON_ASSERT_REASONS = new Set([
  "step",
  "pause",
  "entry",
  "attach",
  "goto",
  "data breakpoint",
  "function breakpoint",
  "instruction breakpoint",
]);

const FATAL_CRASH_PATTERNS: ReadonlyArray<RegExp> = [
  /\b0xc0000005\b/i,
  /\b0xc00000fd\b/i,
  /\b0xc0000094\b/i,
  /\b0xc0000095\b/i,
  /\b0xc000001d\b/i,
  /\b0xc0000006\b/i,
  /\b(?:sigsegv|sigbus|sigfpe|sigill|exc_bad_access|exc_bad_instruction|exc_arithmetic)\b/i,
];

const TRAP_EXCEPTION_PATTERNS: ReadonlyArray<{
  code: string;
  pattern: RegExp;
  label: string;
}> = [
  { code: "0x80000003", pattern: /\b0x80000003\b/i, label: "debug break trap" },
  { code: "exc_breakpoint", pattern: /\bexc_breakpoint\b/i, label: "debug break trap" },
  { code: "sigtrap", pattern: /\bsigtrap\b/i, label: "debug break trap" },
  { code: "breakpoint_trap", pattern: /\btrace\/breakpoint trap\b/i, label: "debug break trap" },
];

const ASSERT_TEXT_PATTERN =
  /\b(assertion\s*failed|assertionerror|debug\.assert|trace\.assert|debugassertexception|assertionexception|contractexception|_wassert|_assert|__assert_fail|__assert_rtn|checkverifyfailed\w*|ensurefailed\w*|assertfailed\w*|verifyfailed\w*)\b/i;

const ASSERT_FRAME_PATTERNS: ReadonlyArray<{
  code: string;
  pattern: RegExp;
  label: string;
}> = [
  {
    code: "ue_assert",
    pattern:
      /(?:^|::|\.)(?:OptionallyLogFormattedEnsure\w*|EnsureFailed\w*|EnsureNotFalse\w*|CheckVerifyFailed\w*|AssertFailed\w*|VerifyFailed\w*|DispatchCheckVerify\w*|LowLevelFatalError\w*)/i,
    label: "Unreal assert",
  },
  {
    code: "crt_assert",
    pattern:
      /(?:^|!|::)(?:_wassert|_assert|__assert_fail|__assert_rtn|_CrtDbgReport\w*)(?:\b|$)/i,
    label: "CRT assert",
  },
  {
    code: "debug_break",
    pattern:
      /(?:^|!|::)(?:DebugBreak|DbgBreakPoint|__debugbreak|PlatformBreak)(?:\b|$)/i,
    label: "debug break",
  },
  {
    code: "dotnet_assert",
    pattern:
      /System\.Diagnostics\.(?:Debug|Trace|DebugProvider)\.(?:Fail|Assert|WriteAssert)\b|DebugAssertException|AssertionException/i,
    label: ".NET assert",
  },
];

const NUMBERED_BREAKPOINT_TEXT = /^breakpoint\s+\d+(?:\.\d+)?\b/i;
const MAX_ASSERT_FRAME_DEPTH = 8;

export const MAX_CONSECUTIVE_SAME_ASSERT_SKIPS = 12;
export const SAME_ASSERT_WINDOW_MS = 2_000;
export const MAX_BURST_ASSERT_SKIPS = 30;
export const BURST_ASSERT_WINDOW_MS = 2_000;

export type AssertStopMatch = {
  code: string;
  label: string;
  detail?: string;
};

export type AssertStopContext = {
  isOwnBreakpoint: boolean;
};

export type AssertSkipDecision =
  | { allow: true }
  | { allow: false; reason: string };

function stoppedDetail(stopped: DapStoppedEvent): string {
  return [stopped.description, stopped.text]
    .map((part) => part?.trim() ?? "")
    .filter(Boolean)
    .join(" — ");
}

function isFatalCrash(detail: string): boolean {
  return FATAL_CRASH_PATTERNS.some((pattern) => pattern.test(detail));
}

function frameSummary(frame: DapStackFrame): string {
  const file = (frame.source?.path ?? frame.source?.name ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .pop();
  if (file && frame.line > 0) return `${frame.name} (${file}:${frame.line})`;
  return frame.name;
}

function pruneOlderThan(timestamps: number[], cutoff: number): void {
  let drop = 0;
  while (drop < timestamps.length && timestamps[drop]! < cutoff) drop += 1;
  if (drop > 0) timestamps.splice(0, drop);
}

export function benignDebuggeeStop(
  stopped: DapStoppedEvent,
): { code: string; label: string } | null {
  if (stopped.reason !== "exception") return null;
  const text = `${stopped.description ?? ""} ${stopped.text ?? ""}`.toLowerCase();
  return BENIGN_EXCEPTIONS.find((entry) => text.includes(entry.code)) ?? null;
}

export function matchAssertStopEvent(
  stopped: DapStoppedEvent,
  context: AssertStopContext,
): AssertStopMatch | null {
  if (context.isOwnBreakpoint) return null;
  const reason = (stopped.reason ?? "").trim().toLowerCase();
  if (!reason || NON_ASSERT_REASONS.has(reason)) return null;
  const detail = stoppedDetail(stopped);
  if (isFatalCrash(detail)) return null;
  if (reason === "assert") {
    return { code: "assert", label: "assert", ...(detail ? { detail } : {}) };
  }
  if (reason === "breakpoint") {
    if (!stopped.hitBreakpointIds?.length && NUMBERED_BREAKPOINT_TEXT.test(detail)) {
      return null;
    }
    return {
      code: "unowned_breakpoint",
      label: "debug break trap",
      ...(detail ? { detail } : {}),
    };
  }
  if (reason === "exception" || reason === "signal") {
    const trap = TRAP_EXCEPTION_PATTERNS.find((entry) => entry.pattern.test(detail));
    if (trap) {
      return {
        code: trap.code,
        label: trap.label,
        ...(detail ? { detail } : {}),
      };
    }
    if (ASSERT_TEXT_PATTERN.test(detail)) {
      return {
        code: "assert_text",
        label: "assert",
        ...(detail ? { detail } : {}),
      };
    }
  }
  return null;
}

export function shouldInspectFramesForAssert(
  stopped: DapStoppedEvent,
  context: AssertStopContext,
): boolean {
  if (context.isOwnBreakpoint) return false;
  const reason = (stopped.reason ?? "").trim().toLowerCase();
  if (reason !== "exception" && reason !== "signal") return false;
  return !isFatalCrash(stoppedDetail(stopped));
}

export function matchAssertStopFrames(
  frames: readonly DapStackFrame[],
): AssertStopMatch | null {
  for (const frame of frames.slice(0, MAX_ASSERT_FRAME_DEPTH)) {
    const name = frame.name ?? "";
    const matched = ASSERT_FRAME_PATTERNS.find((entry) => entry.pattern.test(name));
    if (matched) {
      return {
        code: matched.code,
        label: matched.label,
        detail: frameSummary(frame),
      };
    }
  }
  return null;
}

export function assertStopSignature(
  stopped: DapStoppedEvent,
  match: AssertStopMatch,
  topFrame?: DapStackFrame,
): string {
  const frameKey = topFrame
    ? `${topFrame.name}@${topFrame.source?.path ?? topFrame.source?.name ?? ""}:${topFrame.line}`
    : match.detail ?? "";
  return `${stopped.threadId ?? ""}|${stopped.reason ?? ""}|${match.code}|${frameKey}`;
}

export class AssertSkipGuard {
  private readonly burstTimestamps: number[] = [];
  private readonly sameTimestamps: number[] = [];
  private lastSignature = "";

  record(signature: string, now = Date.now()): AssertSkipDecision {
    pruneOlderThan(this.burstTimestamps, now - BURST_ASSERT_WINDOW_MS);
    if (this.burstTimestamps.length >= MAX_BURST_ASSERT_SKIPS) {
      return {
        allow: false,
        reason: `${MAX_BURST_ASSERT_SKIPS}× in ${BURST_ASSERT_WINDOW_MS / 1000}s`,
      };
    }
    if (signature !== this.lastSignature) {
      this.lastSignature = signature;
      this.sameTimestamps.length = 0;
    } else {
      pruneOlderThan(this.sameTimestamps, now - SAME_ASSERT_WINDOW_MS);
      if (this.sameTimestamps.length >= MAX_CONSECUTIVE_SAME_ASSERT_SKIPS) {
        return {
          allow: false,
          reason: `${MAX_CONSECUTIVE_SAME_ASSERT_SKIPS}× in ${SAME_ASSERT_WINDOW_MS / 1000}s`,
        };
      }
    }
    this.burstTimestamps.push(now);
    this.sameTimestamps.push(now);
    return { allow: true };
  }

  reset(): void {
    this.burstTimestamps.length = 0;
    this.sameTimestamps.length = 0;
    this.lastSignature = "";
  }
}
