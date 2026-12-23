import type { TurnContextPart } from "../session/types.js";

export function formatTurnContextForWire(part: TurnContextPart): string {
  const header =
    part.source === "peer_inbound"
      ? "Delivered automatically from another device; not written by the local user."
      : part.source === "turn_revert"
        ? "File checkpoint actions performed by the user since the previous turn; not typed by the user."
        : part.source === "computer_shortcut_fallback"
          ? "Partial progress from an automatic Computer Use shortcut that stopped before completion; continue from the current live screen without repeating completed steps."
          : part.source === "hook_feedback"
            ? "Delivered automatically by a lifecycle hook; address it before stopping."
            : part.source === "background_task"
              ? "Delivered automatically when a background task in this session exited; not written by the user."
              : part.source === "plugin_callback"
                ? "Delivered automatically as an asynchronous tool/event callback from a plugin; not written by the local user. Review it and execute the next step."
                : "Captured automatically when this message was sent; not written by the user.";
  return [
    `<turn_context source="${part.source}">`,
    header,
    part.text.trim(),
    "</turn_context>",
  ].join("\n");
}
