import { ToolReturnCode } from "../../session/returnCodes.js";
import type { ToolDefinition, ToolHandler } from "../types.js";
import { abortIfSignaled, failureResult, textResult } from "../pathUtil.js";
import { debugPort, isToolResult } from "./debugToolSupport.js";

const ACTIONS = ["status", "set"] as const;

export const debugSkipAssertsDefinition: ToolDefinition = {
  name: "debug_skip_asserts",
  description:
    "Read or toggle Dev Mode's global automatic assert-skipping switch (synced immediately with the Debug panel button " +
    "and persisted in Dev Mode preferences; off by default). When enabled, the debugger automatically resumes unowned " +
    "debug-break traps (such as Windows 0x80000003 / SIGTRAP / __debugbreak) and Unreal, CRT, .NET, or CDP assertion stops " +
    "with tight-loop protection, without skipping user breakpoints or fatal hardware crashes (such as 0xc0000005 / SIGSEGV). " +
    "Pass enabled=true or enabled=false to update, or omit enabled to inspect the current setting and skipped assert count.",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [...ACTIONS],
        description:
          "Optional: status reads the current toggle and skipped count; set updates it (inferred when enabled is provided).",
      },
      enabled: {
        type: "boolean",
        description: "Set true to automatically skip assert breaks, or false to pause on them normally.",
      },
      resume_if_paused: {
        type: "boolean",
        description:
          "When enabling (enabled=true), immediately continue if the active session is currently paused on an assert stop (default true).",
      },
    },
    additionalProperties: false,
  },
  defaultPermissionLevel: 1,
};

export const debugSkipAssertsHandler: ToolHandler = async (args, context) => {
  const aborted = abortIfSignaled(context.signal);
  if (aborted) return aborted;

  const rawAction = typeof args.action === "string" ? args.action.trim() : "";
  if (rawAction && !ACTIONS.includes(rawAction as (typeof ACTIONS)[number])) {
    return failureResult(
      'action must be one of "status", "set".',
      ToolReturnCode.InvalidArguments,
    );
  }
  const hasEnabled = args.enabled !== undefined;
  if (hasEnabled && typeof args.enabled !== "boolean") {
    return failureResult(
      '"enabled" must be a boolean.',
      ToolReturnCode.InvalidArguments,
    );
  }
  const hasResume = args.resume_if_paused !== undefined;
  if (hasResume && typeof args.resume_if_paused !== "boolean") {
    return failureResult(
      '"resume_if_paused" must be a boolean.',
      ToolReturnCode.InvalidArguments,
    );
  }

  const mode = rawAction || (hasEnabled ? "set" : "status");
  if (mode === "status" && (hasEnabled || hasResume)) {
    return failureResult(
      '"enabled" and "resume_if_paused" apply to action=set only.',
      ToolReturnCode.InvalidArguments,
    );
  }
  if (mode === "set" && !hasEnabled) {
    return failureResult(
      'action=set requires a boolean "enabled".',
      ToolReturnCode.InvalidArguments,
    );
  }
  if (hasResume && args.enabled !== true) {
    return failureResult(
      '"resume_if_paused" applies when enabled=true only.',
      ToolReturnCode.InvalidArguments,
    );
  }

  const port = debugPort(context);
  if (isToolResult(port)) return port;

  if (mode === "status") {
    const result = await port.getSkipAsserts();
    if (!result.ok) {
      return failureResult(
        `Could not read skip_asserts — ${result.message}`,
        ToolReturnCode.GenericFailure,
      );
    }
    const suffix =
      result.skippedAssertCount > 0
        ? ` (skipped ${result.skippedAssertCount} in active session)`
        : "";
    return textResult(
      `skip_asserts: ${result.enabled ? "on" : "off"}${suffix}`,
      ToolReturnCode.Success,
    );
  }

  const enabled = args.enabled as boolean;
  const resumeIfPaused = enabled ? args.resume_if_paused !== false : false;
  const result = await port.setSkipAsserts({ enabled, resumeIfPaused });
  if (!result.ok) {
    return failureResult(
      `Could not update skip_asserts — ${result.message}`,
      ToolReturnCode.GenericFailure,
    );
  }
  const notes: string[] = [];
  if (result.skippedAssertCount > 0) {
    notes.push(`skipped ${result.skippedAssertCount} in active session`);
  }
  if (result.resumed) notes.push("resumed paused assert");
  const detail = notes.length > 0 ? ` (${notes.join("; ")})` : "";
  return textResult(
    `skip_asserts: ${result.enabled ? "on" : "off"} — saved to Dev Mode preferences${detail}.`,
    ToolReturnCode.Success,
  );
};
