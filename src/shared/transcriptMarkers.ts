export const STEER_CONTINUATION_PART_ID = "turn-continuation:steer";

export const RETRY_CONTINUATION_PART_ID = "turn-continuation:retry";

export const WORKFLOW_STEP_PART_ID_PREFIX = "workflow-step:";

export const WIRE_OVERLAY_HEADER =
  "[Role overlay — ephemeral, not from the user]";

export function wrapWireOverlayBody(body: string): string {
  return `${WIRE_OVERLAY_HEADER}\n${body}`;
}

export function isWireOverlayUserContent(content: string): boolean {
  return content.startsWith(WIRE_OVERLAY_HEADER);
}

export function isWireOverlayTranscriptMessage(message: {
  role: string;
  parts?: Array<{ type?: unknown; text?: unknown }>;
}): boolean {
  if (message.role !== "user") return false;
  const text = (message.parts ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => String(part.text))
    .join("\n")
    .trimStart();
  return isWireOverlayUserContent(text);
}

export function isSteerContinuationMessage(message: {
  role: string;
  parts: ReadonlyArray<{ type?: unknown; id?: unknown }>;
}): boolean {
  return (
    message.role === "user" &&
    message.parts.some(
      (part) =>
        part.type === "text" && part.id === STEER_CONTINUATION_PART_ID,
    )
  );
}

export function isRetryContinuationMessage(message: {
  role: string;
  parts: ReadonlyArray<{ type?: unknown; id?: unknown }>;
}): boolean {
  return (
    message.role === "user" &&
    message.parts.some(
      (part) =>
        part.type === "text" && part.id === RETRY_CONTINUATION_PART_ID,
    )
  );
}
