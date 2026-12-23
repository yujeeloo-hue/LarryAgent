import { ToolReturnCode } from "../../session/returnCodes.js";
import type {
  JsonObject,
  ToolDefinition,
  ToolHandler,
  ToolRiskAssessment,
  ToolRiskAssessor,
  ToolRiskRewrite,
} from "../types.js";
import {
  abortIfSignaled,
  cancelledResult,
  failureResult,
  textResult,
  workspaceRootAbsolute,
} from "../pathUtil.js";
import { analyzeShellCommand } from "../policy/shellSafety.js";
import { worstFinding } from "../policy/shellDangerRules.js";
import { getShellSafetyConfig } from "../policy/shellSafetyConfig.js";
import { commandTouchesControlPlane } from "../policy/controlPlane.js";
import { execShellProcess } from "../shellExec.js";
import { resolveBackgroundTasks } from "../backgroundTaskPort.js";
import { IS_WINDOWS } from "../../platformCaps.js";
import { SHELL_TOOL_NAME } from "../shellToolName.js";

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_CHARS = 200_000;

export const runShellDefinition: ToolDefinition = {
  name: SHELL_TOOL_NAME,
  description: IS_WINDOWS
    ? "Run a command in the workspace root using cmd.exe. " +
      "Set background=true for long-running jobs (transcoding, builds, tests) or persistent servers/watchers so the main conversation can continue immediately. " +
      "Do NOT use this for scp uploads to a remote host — call upload_files instead."
    : "Run a shell command starting in the workspace root. " +
      "Set background=true for long-running jobs (transcoding, builds, tests) or persistent servers/watchers so the main conversation can continue immediately. " +
      "Do NOT use this for rsync/scp uploads to a remote host — call upload_files instead.",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command to execute." },
      background: {
        type: "boolean",
        description:
          "Run in the background without blocking the conversation. If the command exits within wait_ms, returns its result synchronously.",
      },
      kind: {
        type: "string",
        enum: ["job", "daemon"],
        description:
          "Background only — 'job' (default) expects exit and notifies you automatically on completion; 'daemon' is for long-lived servers/watchers (notifies on unexpected crash).",
      },
      wait_ms: {
        type: "integer",
        description:
          "Background only — initial observation window in ms (default 2500, max 15000) to capture startup logs or catch quick exits before backgrounding.",
      },
      label: {
        type: "string",
        description:
          "Background only — short human-readable title shown in the Background panel. Write it in English whenever possible (e.g. 'Vite dev server', 'FFmpeg transcode', 'Test suite').",
      },
      cleanup: {
        type: "string",
        enum: ["session", "turn"],
        description:
          "Background only — 'session' (default) keeps the process alive across turns until stopped or session ends; 'turn' stops it automatically when the current turn finishes.",
      },
      notify_on_exit: {
        type: "boolean",
        description:
          "Background only — notify this conversation automatically when the process exits (default true for job, false for daemon except unexpected crashes).",
      },
    },
    required: ["command"],
  },
  defaultPermissionLevel: 1,
  assessRisk: runShellRiskAssessor,
};

const REMOTE_UPLOAD_RE = /\brsync\b[\s\S]*?[\w@][\w.-]*:[\/]\S*/;
export function isRemoteRsyncUpload(command: string): boolean {
  return REMOTE_UPLOAD_RE.test(command);
}

function assessRunShellRisk(input: {
  arguments: JsonObject;
  fullPermissionsEnabled: boolean;
  reviewHighRisk?: boolean;
  workspacePath?: string;
}): ToolRiskAssessment {
  const command = typeof input.arguments.command === "string" ? input.arguments.command : null;
  if (command === null || command.trim().length === 0) {
    return { action: "defer" };
  }
  const cpHit = commandTouchesControlPlane(command);
  if (cpHit.protected) {
    return {
      action: "confirm",
      fatal: true,
      forceAsk: true,
      reason: cpHit.reason ?? "Command touches protected plugin control-plane configuration.",
      hint: "Requires explicit manual confirmation (auto-approval and always-allow cache are bypassed).",
    };
  }
  const workspacePath =
    input.workspacePath && input.workspacePath.trim().length > 0
      ? input.workspacePath
      : process.cwd();
  const analysis = analyzeShellCommand(command, { workspacePath });

  const rewrite: ToolRiskRewrite | undefined = analysis.rewrite
    ? {
        type: "trash",
        targets: analysis.rewrite.targets,
        force: analysis.rewrite.force,
        originalCommand: analysis.rewrite.originalCommand,
      }
    : undefined;

  if (analysis.rmUnrewritable) {
    const f =
      analysis.findings.find(
        (x) => x.ruleId === "rm-unrewritable" || x.ruleId === "rm-unresolvable-target",
      ) ?? analysis.findings[0];
    return {
      action: "block",
      reason: f?.reason ?? "rm cannot be safely routed to the Trash.",
      ...(f?.hint ? { hint: f.hint } : {}),
    };
  }

  if (analysis.riskClass === "normal") {
    return rewrite ? { action: "allow", rewrite } : { action: "allow" };
  }

  const finding = worstFinding(analysis.findings);
  if (!finding) return { action: "allow" };

  if (finding.severity === "fatal") {
    if (getShellSafetyConfig().fatalPolicy === "block") {
      return { action: "block", reason: finding.reason, ...(finding.hint ? { hint: finding.hint } : {}) };
    }
    return {
      action: "confirm",
      fatal: true,
      reason: finding.reason,
      ...(finding.hint ? { hint: finding.hint } : {}),
      ...(rewrite ? { rewrite } : {}),
    };
  }

  if (input.fullPermissionsEnabled && input.reviewHighRisk !== true) {
    return rewrite ? { action: "allow", rewrite } : { action: "allow" };
  }
  return {
    action: "confirm",
    fatal: false,
    reason: finding.reason,
    ...(finding.hint ? { hint: finding.hint } : {}),
    ...(rewrite ? { rewrite } : {}),
  };
}

export function runShellRiskAssessor(input: {
  arguments: JsonObject;
  fullPermissionsEnabled: boolean;
  reviewHighRisk?: boolean;
  workspacePath?: string;
}): ToolRiskAssessment {
  return assessRunShellRisk(input);
}

function truncate(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n…(truncated)`;
}


export const runShellHandler: ToolHandler = async (args, context) => {
  const aborted = abortIfSignaled(context.signal);
  if (aborted) return aborted;

  const command = typeof args.command === "string" ? args.command : null;
  if (command === null || command.trim().length === 0) {
    return failureResult(
      'Invalid arguments: "command" (string) is required.',
      ToolReturnCode.InvalidArguments,
    );
  }

  if (isRemoteRsyncUpload(command)) {
    return failureResult(
      'rsync uploads to a remote host must use the upload_files tool ' +
        '(args: src, dest_host, dest_path, optional delete/dry_run/excludes). ' +
        "Re-issue the call as upload_files.",
      ToolReturnCode.InvalidArguments,
    );
  }

  const cwd = workspaceRootAbsolute(context.workspacePath);

  if (args.background === true) {
    if (context.subagentTurn) {
      return failureResult(
        "Background tasks cannot be started from a subagent; run the command synchronously or ask the parent session.",
        ToolReturnCode.PermissionDenied,
      );
    }
    const bgPort = resolveBackgroundTasks(context);
    const sessionId = context.sessionId?.trim() ?? "";
    if (!bgPort || !sessionId) {
      return failureResult(
        "Background execution is unavailable in this host. Run the command without background=true.",
        ToolReturnCode.GenericFailure,
      );
    }
    const kind = args.kind === "daemon" ? "daemon" : "job";
    const cleanup = args.cleanup === "turn" ? "turn" : "session";
    const label = typeof args.label === "string" && args.label.trim() ? args.label.trim() : undefined;
    const waitMs =
      typeof args.wait_ms === "number" && Number.isFinite(args.wait_ms)
        ? Math.max(0, Math.min(15_000, Math.floor(args.wait_ms)))
        : 2_500;
    const notifyOnExit =
      typeof args.notify_on_exit === "boolean" ? args.notify_on_exit : undefined;

    const started = await bgPort.start({
      sessionId,
      ...(context.toolCallId ? { toolCallId: context.toolCallId } : {}),
      command,
      cwd,
      ...(label ? { label } : {}),
      kind,
      cleanup,
      ...(notifyOnExit !== undefined ? { notifyOnExit } : {}),
      waitMs,
      ...(context.signal ? { signal: context.signal } : {}),
    });

    if (!started.ok) {
      if (started.cancelled) return cancelledResult();
      return failureResult(started.message, ToolReturnCode.GenericFailure);
    }

    if (started.settledEarly) {
      const signalName = started.signal;
      const exit = started.exitCode ?? (signalName ? 1 : 0);
      const parts = [
        `$ ${command}`,
        `cwd ${cwd}`,
        `exit ${exit}${signalName ? ` signal=${signalName}` : ""}`,
      ];
      if (started.stdout) parts.push("--- stdout ---", truncate(started.stdout));
      if (started.stderr) parts.push("--- stderr ---", truncate(started.stderr));
      const out = textResult(
        parts.join("\n"),
        exit === 0 ? ToolReturnCode.Success : ToolReturnCode.GenericFailure,
      );
      return context.shellStructuredReceipt
        ? { ...out, receipt: shellReceipt(exit, started.stdout, started.stderr, false, signalName) }
        : out;
    }

    const s = started.summary;
    const lines = [
      `Started background ${s.kind} "${s.label}"`,
      `task_id ${s.id} · pid ${s.pid ?? "n/a"} · cleanup ${s.cleanup} · notify_on_exit ${s.notifyOnExit}`,
      `$ ${command}`,
      `cwd ${cwd}`,
    ];
    if (s.detectedUrls.length > 0) {
      lines.push(`urls ${s.detectedUrls.join(", ")}`);
    }
    if (s.logPath) {
      lines.push(`log_path ${s.logPath}`);
    }
    if (started.initialOutput) {
      lines.push("--- initial output ---", started.initialOutput);
    }
    lines.push(
      s.kind === "job"
        ? "This task is running in the background; you will be notified automatically when it finishes. Use background_task (logs / send_input / stop) to inspect or control it."
        : "This daemon is running in the background. Use background_task (logs / send_input / stop) to inspect or stop it once temporary debugging is complete.",
    );
    return textResult(lines.join("\n"), ToolReturnCode.Success);
  }

  const result = await (context.cocoShell ?? execShellProcess)({
    command,
    cwd,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    ...(context.signal ? { signal: context.signal } : {}),
  });

  if (result.status === "cancelled") {
    return cancelledResult();
  }
  if (result.status === "timeout") {
    const timedOut = failureResult(
      truncate(
        `Command timed out after ${DEFAULT_TIMEOUT_MS}ms\n${result.stderr || result.stdout}`,
      ),
      ToolReturnCode.Timeout,
    );
    return context.shellStructuredReceipt
      ? { ...timedOut, receipt: shellReceipt(null, result.stdout, result.stderr, true) }
      : timedOut;
  }
  if (result.status === "spawn-error") {
    return failureResult(
      result.errorMessage ?? "Failed to spawn shell",
      ToolReturnCode.GenericFailure,
    );
  }

  const signalName = result.signalName;
  const exit = result.exitCode ?? (signalName ? 1 : 0);
  const parts = [
    `$ ${command}`,
    `cwd ${cwd}`,
    `exit ${exit}${signalName ? ` signal=${signalName}` : ""}`,
  ];
  const stdoutText = result.stdout;
  if (stdoutText) parts.push("--- stdout ---", truncate(stdoutText));
  if (result.stderr) parts.push("--- stderr ---", truncate(result.stderr));
  const body = parts.join("\n");

  const out = textResult(
    body,
    exit === 0 ? ToolReturnCode.Success : ToolReturnCode.GenericFailure,
  );
  return context.shellStructuredReceipt
    ? { ...out, receipt: shellReceipt(exit, result.stdout, result.stderr, false, signalName) }
    : out;
};

const RECEIPT_TEXT_CHARS = 4_000;

function shellReceipt(
  exitCode: number | null,
  stdout: string | undefined,
  stderr: string | undefined,
  timedOut: boolean,
  signal?: string | null,
): JsonObject {
  return {
    exitCode,
    timedOut,
    signal: signal ?? null,
    stdout: (stdout ?? "").slice(0, RECEIPT_TEXT_CHARS),
    stderr: (stderr ?? "").slice(0, RECEIPT_TEXT_CHARS),
  };
}

