const IS_WINDOWS_HOST =
  typeof process !== "undefined" && process.platform === "win32";

export const SHELL_TOOL_NAME = IS_WINDOWS_HOST ? "exec_command" : "run_shell";

export const SHELL_TOOL_NAMES: readonly string[] = ["run_shell", "exec_command"];

export function isShellToolName(name: string): boolean {
  return name === "run_shell" || name === "exec_command";
}
