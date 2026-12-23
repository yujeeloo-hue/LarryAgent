import type { BackgroundTaskCompletionEvent } from "../shared/backgroundTasks.js";
import type { MessagePart } from "../session/types.js";

function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

export function formatBackgroundTaskEventsForWire(
  events: readonly BackgroundTaskCompletionEvent[],
): string {
  const blocks = events.map((ev) => {
    const lines = [
      `<background_task_event task_id="${ev.taskId}" kind="${ev.kind}" status="${ev.status}">`,
      `label: ${ev.label}`,
      `command: ${ev.command}`,
      `exit_code: ${ev.exitCode ?? "n/a"}${ev.signal ? ` (signal ${ev.signal})` : ""}`,
      `duration: ${formatDuration(ev.durationMs)}`,
    ];
    if (ev.detectedUrls.length > 0) {
      lines.push(`urls: ${ev.detectedUrls.join(", ")}`);
    }
    if (ev.logPath) {
      lines.push(`log_path: ${ev.logPath}`);
    }
    if (ev.outputTail.trim().length > 0) {
      lines.push("--- output tail ---", ev.outputTail.trim());
    }
    lines.push("</background_task_event>");
    return lines.join("\n");
  });

  const intro =
    events.length === 1
      ? "A background task in this session has exited. Review the result below and respond or continue the task accordingly."
      : `${events.length} background tasks in this session have exited. Review the results below and respond or continue the task accordingly.`;

  return `${intro}\n\n${blocks.join("\n\n")}`;
}

export function createBackgroundTaskWirePart(
  events: readonly BackgroundTaskCompletionEvent[],
): MessagePart | null {
  if (events.length === 0) return null;
  return {
    type: "turn_context",
    source: "background_task",
    text: formatBackgroundTaskEventsForWire(events),
  };
}

export function createBackgroundTaskNoticeParts(
  events: readonly BackgroundTaskCompletionEvent[],
): MessagePart[] {
  return events.map((ev) => ({
    type: "background_task_notice",
    taskId: ev.taskId,
    label: ev.label,
    status: ev.status,
    exitCode: ev.exitCode,
    durationMs: ev.durationMs,
  }));
}

export function createBackgroundTaskEventParts(
  events: readonly BackgroundTaskCompletionEvent[],
  options: { includeNotices?: boolean } = {},
): MessagePart[] {
  const wire = createBackgroundTaskWirePart(events);
  if (!wire) return [];
  if (options.includeNotices === false) return [wire];
  return [wire, ...createBackgroundTaskNoticeParts(events)];
}
