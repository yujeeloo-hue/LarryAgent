import { ToolReturnCode } from "../../session/returnCodes.js";
import type { BackgroundTaskSummary } from "../../shared/backgroundTasks.js";
import type { ToolDefinition, ToolHandler } from "../types.js";
import { abortIfSignaled, failureResult, textResult } from "../pathUtil.js";
import { resolveBackgroundTasks } from "../backgroundTaskPort.js";

const MAX_LOG_RETURN_CHARS = 32_000;

export const backgroundTaskDefinition: ToolDefinition = {
  name: "background_task",
  description:
    "Inspect and control background tasks started in this session via exec_command(background=true). " +
    "Actions: list (all session background tasks), logs (status + recent or offset-paginated output), " +
    "send_input (write to stdin or send SIGINT/EOF), stop (terminate process group). " +
    "Always stop temporary debug servers once verification is done; do not poll in a tight loop — completed jobs notify you automatically.",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["list", "logs", "send_input", "stop"],
        description:
          "list = list session tasks; logs = read status and output; send_input = write to stdin or send SIGINT/EOF; stop = terminate task.",
      },
      task_id: {
        type: "string",
        description: "Background task id returned by exec_command(background=true). Required for logs, send_input, and stop.",
      },
      tail_lines: {
        type: "integer",
        description: "logs only — return at most this many trailing lines (default 120).",
      },
      offset_bytes: {
        type: "integer",
        description: "logs only — byte offset to read incrementally from the disk log.",
      },
      input: {
        type: "string",
        description: "send_input only — text to write to stdin (newline appended by default).",
      },
      append_newline: {
        type: "boolean",
        description: "send_input only — append a newline after input (default true).",
      },
      signal: {
        type: "string",
        enum: ["SIGINT", "EOF"],
        description: "send_input only — send SIGINT (^C) or close stdin (EOF) instead of writing text.",
      },
    },
    required: ["action"],
    additionalProperties: false,
  },
  defaultPermissionLevel: 1,
};

function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

function formatSummaryLine(task: BackgroundTaskSummary): string {
  const dur = formatDuration((task.endedAt ?? Date.now()) - task.startedAt);
  const exit =
    task.status === "running"
      ? "running"
      : `${task.status}${task.exitCode !== null ? ` (exit ${task.exitCode})` : ""}`;
  const urls = task.detectedUrls.length > 0 ? ` · ${task.detectedUrls.join(", ")}` : "";
  return `- ${task.id} · ${task.label} · ${task.kind}/${task.cleanup} · ${exit} · ${dur}${urls}\n  $ ${task.command}`;
}

export const backgroundTaskHandler: ToolHandler = async (args, context) => {
  const aborted = abortIfSignaled(context.signal);
  if (aborted) return aborted;

  const port = resolveBackgroundTasks(context);
  if (!port) {
    return failureResult(
      "Background tasks are unavailable in this host.",
      ToolReturnCode.GenericFailure,
    );
  }

  const sessionId = context.sessionId?.trim() ?? "";
  if (!sessionId) {
    return failureResult(
      "No active session for background tasks.",
      ToolReturnCode.NotFound,
    );
  }

  const action = typeof args.action === "string" ? args.action.trim() : "";
  if (!["list", "logs", "send_input", "stop"].includes(action)) {
    return failureResult(
      'Invalid arguments: "action" must be one of "list", "logs", "send_input", "stop".',
      ToolReturnCode.InvalidArguments,
    );
  }

  if (action === "list") {
    const tasks = port.list(sessionId);
    if (tasks.length === 0) {
      return textResult("No background tasks in this session.", ToolReturnCode.Success);
    }
    const running = tasks.filter((t) => t.status === "running").length;
    const lines = [
      `Session background tasks (${running} running, ${tasks.length} total):`,
      ...tasks.map(formatSummaryLine),
    ];
    return textResult(lines.join("\n"), ToolReturnCode.Success);
  }

  const taskId = typeof args.task_id === "string" ? args.task_id.trim() : "";
  if (!taskId) {
    return failureResult(
      `Invalid arguments: "task_id" is required for action "${action}".`,
      ToolReturnCode.InvalidArguments,
    );
  }

  const task = port.get(taskId);
  if (!task || task.sessionId !== sessionId) {
    return failureResult(
      `Unknown background task "${taskId}" in this session. Call background_task(action="list") to see available tasks.`,
      ToolReturnCode.NotFound,
    );
  }

  if (action === "logs") {
    const tailLines =
      typeof args.tail_lines === "number" && Number.isFinite(args.tail_lines) && args.tail_lines > 0
        ? Math.min(500, Math.floor(args.tail_lines))
        : 120;
    const offsetBytes =
      typeof args.offset_bytes === "number" && Number.isFinite(args.offset_bytes) && args.offset_bytes >= 0
        ? Math.floor(args.offset_bytes)
        : undefined;
    const read = port.readLog(taskId, {
      ...(offsetBytes !== undefined ? { offsetBytes } : { tailLines }),
      limitBytes: MAX_LOG_RETURN_CHARS,
    });
    if (!read.ok) {
      return failureResult(read.message, ToolReturnCode.GenericFailure);
    }
    const dur = formatDuration((task.endedAt ?? Date.now()) - task.startedAt);
    const header = [
      `task_id ${task.id} · ${task.label}`,
      `$ ${task.command}`,
      `status ${task.status} · kind ${task.kind} · cleanup ${task.cleanup} · exit ${task.exitCode ?? "n/a"} · ${dur}`,
      ...(task.detectedUrls.length > 0 ? [`urls ${task.detectedUrls.join(", ")}`] : []),
      ...(task.logPath ? [`log_path ${task.logPath}`] : []),
      `bytes ${read.offsetBytes}..${read.nextOffsetBytes} / ${read.totalBytes}${read.truncated ? " (truncated)" : ""}`,
      "--- output ---",
      read.content.trim().length > 0 ? read.content.slice(-MAX_LOG_RETURN_CHARS) : "(no output yet)",
    ];
    return textResult(header.join("\n"), ToolReturnCode.Success);
  }

  if (action === "send_input") {
    const signal =
      args.signal === "SIGINT" || args.signal === "EOF" ? args.signal : undefined;
    const input = typeof args.input === "string" ? args.input : "";
    if (!signal && input.length === 0) {
      return failureResult(
        'Invalid arguments: send_input requires either "input" (string) or "signal" ("SIGINT" | "EOF").',
        ToolReturnCode.InvalidArguments,
      );
    }
    const appendNewline =
      typeof args.append_newline === "boolean" ? args.append_newline : true;
    const res = port.sendInput(taskId, input, {
      appendNewline,
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) {
      return failureResult(res.message, ToolReturnCode.GenericFailure);
    }
    return textResult(
      signal
        ? `Sent ${signal} to background task ${taskId} (${task.label}).`
        : `Sent input to background task ${taskId} (${task.label}).`,
      ToolReturnCode.Success,
    );
  }

  const stopped = port.stop(taskId);
  if (!stopped.ok) {
    return failureResult(stopped.message, ToolReturnCode.GenericFailure);
  }
  return textResult(
    `Stopping background task ${taskId} (${task.label}). The process group has been signaled to terminate.`,
    ToolReturnCode.Success,
  );
};
