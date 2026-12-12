import type { TurnContextPart } from "../session/types.js";

export function formatTurnContextForWire(part: TurnContextPart): string {
  const header =
    part.source === "peer_inbound"
      ? "Delivered automatically from another device; not written by the local user."
      : part.source === "turn_revert"
        ? "File checkpoint actions performed by the user since the previous turn; not typed by the user."
        : "Captured automatically when this message was sent; not written by the user.";
  return [
    `<turn_context source="${part.source}">`,
    header,
    part.text.trim(),
    "</turn_context>",
  ].join("\n");
}
