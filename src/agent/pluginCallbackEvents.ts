import type { MessagePart } from "../session/types.js";
import type { PluginCallbackEvent } from "../plugins/types.js";

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function summarizePluginCallback(ev: PluginCallbackEvent): string {
  const raw =
    ev.text?.trim() ||
    (ev.payload !== undefined ? JSON.stringify(ev.payload) : "");
  const singleLine = raw.replace(/\s+/g, " ").trim();
  if (!singleLine) {
    return ev.event ? `Event "${ev.event}" triggered` : "Callback received";
  }
  return singleLine.length > 180 ? `${singleLine.slice(0, 179)}…` : singleLine;
}

export function formatPluginCallbackEventsForWire(
  events: readonly PluginCallbackEvent[],
): string {
  const blocks = events.map((ev) => {
    const attrs = [
      `plugin="${escapeAttr(ev.pluginDir)}"`,
      `callback_id="${escapeAttr(ev.callbackId)}"`,
      `status="${ev.isError ? "error" : "ok"}"`,
    ];
    if (ev.event) attrs.push(`event="${escapeAttr(ev.event)}"`);
    if (ev.toolName) attrs.push(`tool="${escapeAttr(ev.toolName)}"`);
    if (ev.toolCallId) attrs.push(`tool_call_id="${escapeAttr(ev.toolCallId)}"`);

    const lines = [`<plugin_callback ${attrs.join(" ")}>`];
    if (ev.text?.trim()) {
      lines.push(ev.text.trim());
    }
    if (ev.payload !== undefined) {
      lines.push("--- payload ---", JSON.stringify(ev.payload, null, 2));
    }
    lines.push("</plugin_callback>");
    return lines.join("\n");
  });

  const intro =
    events.length === 1
      ? "A plugin callback event arrived for this session. Review the callback payload below and execute the appropriate next step."
      : `${events.length} plugin callback events arrived for this session. Review the callback payloads below and execute the appropriate next steps.`;

  return `${intro}\n\n${blocks.join("\n\n")}`;
}

export function createPluginCallbackWirePart(
  events: readonly PluginCallbackEvent[],
): MessagePart | null {
  if (events.length === 0) return null;
  return {
    type: "turn_context",
    source: "plugin_callback",
    text: formatPluginCallbackEventsForWire(events),
  };
}

export function createPluginCallbackNoticeParts(
  events: readonly PluginCallbackEvent[],
): MessagePart[] {
  return events.map((ev) => ({
    type: "plugin_callback_notice",
    pluginDir: ev.pluginDir,
    callbackId: ev.callbackId,
    ...(ev.event ? { event: ev.event } : {}),
    ...(ev.toolName ? { toolName: ev.toolName } : {}),
    ...(ev.toolCallId ? { toolCallId: ev.toolCallId } : {}),
    status: ev.isError ? "error" : "ok",
    summary: summarizePluginCallback(ev),
  }));
}

export function createPluginCallbackEventParts(
  events: readonly PluginCallbackEvent[],
  options: { includeNotices?: boolean } = {},
): MessagePart[] {
  const wire = createPluginCallbackWirePart(events);
  if (!wire) return [];
  if (options.includeNotices === false) return [wire];
  return [wire, ...createPluginCallbackNoticeParts(events)];
}
