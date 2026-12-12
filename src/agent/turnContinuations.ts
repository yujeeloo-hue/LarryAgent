import {
  RETRY_CONTINUATION_PART_ID,
  STEER_CONTINUATION_PART_ID,
  WORKFLOW_STEP_PART_ID_PREFIX,
  type Message,
  type MessagePart,
} from "../session/types.js";

export function markPartsAsSteerContinuation(parts: MessagePart[]): void {
  const text = parts.find((part) => part.type === "text");
  if (text) {
    text.id = STEER_CONTINUATION_PART_ID;
    return;
  }
  parts.unshift({
    type: "text",
    text: "",
    id: STEER_CONTINUATION_PART_ID,
  });
}

export function isSteerContinuation(message: Message): boolean {
  return (
    message.role === "user" &&
    message.parts.some(
      (part) =>
        part.type === "text" && part.id === STEER_CONTINUATION_PART_ID,
    )
  );
}

export const RETRY_CONTINUATION_PROMPT =
  "The previous turn was interrupted by an error before the task finished. " +
  "Continue the task from where it stopped: verify the current state first, " +
  "do not repeat work that already succeeded, and proceed until the task is complete.";

export function markPartsAsRetryContinuation(parts: MessagePart[]): void {
  const text = parts.find((part) => part.type === "text");
  if (text) {
    text.id = RETRY_CONTINUATION_PART_ID;
    return;
  }
  parts.unshift({
    type: "text",
    text: "",
    id: RETRY_CONTINUATION_PART_ID,
  });
}

export function isRetryContinuation(message: Message): boolean {
  return (
    message.role === "user" &&
    message.parts.some(
      (part) =>
        part.type === "text" && part.id === RETRY_CONTINUATION_PART_ID,
    )
  );
}

export function encodeWorkflowStepPartId(label?: string): string {
  const clean = typeof label === "string" ? label.trim().slice(0, 80) : "";
  return `${WORKFLOW_STEP_PART_ID_PREFIX}${clean}`;
}

export function markPartsAsWorkflowStep(
  parts: MessagePart[],
  label?: string,
): void {
  const id = encodeWorkflowStepPartId(label);
  const text = parts.find((part) => part.type === "text");
  if (text) {
    text.id = id;
    return;
  }
  parts.unshift({ type: "text", text: "", id });
}

export function getWorkflowStepLabel(
  parts: ReadonlyArray<{ type?: string; id?: unknown }>,
): string | null {
  for (const part of parts) {
    if (
      part.type === "text" &&
      typeof part.id === "string" &&
      part.id.startsWith(WORKFLOW_STEP_PART_ID_PREFIX)
    ) {
      return part.id.slice(WORKFLOW_STEP_PART_ID_PREFIX.length).trim();
    }
  }
  return null;
}

export function isWorkflowStepMessage(message: Message): boolean {
  return message.role === "user" && getWorkflowStepLabel(message.parts) !== null;
}
