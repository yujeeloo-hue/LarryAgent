export type F12ShortcutAction = "goto-definition" | "find-usages";

export function classifyF12Shortcut(input: {
  type: string;
  key: string;
  shift: boolean;
  control: boolean;
  alt: boolean;
  meta: boolean;
}): F12ShortcutAction | null {
  if (input.type !== "keyDown") return null;
  if (input.key !== "F12" && input.key !== "f12") return null;
  if (input.control || input.alt || input.meta) return null;
  return input.shift ? "find-usages" : "goto-definition";
}
