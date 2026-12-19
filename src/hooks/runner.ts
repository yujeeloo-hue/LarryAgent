import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { runAgentHook } from "./agentRunner.js";
import { runCommandHook } from "./commandRunner.js";
import {
  claudeLocalSettingsPath,
  claudeProjectSettingsPath,
  loadedHooksAsListEntries,
  loadHookConfigs,
  projectHooksPath,
  userHooksPath,
  type LoadedHookConfigs,
  type ResolvedHookHandlerItem,
} from "./config.js";
import { runHttpHook } from "./httpRunner.js";
import {
  matcherCandidatesForEvent,
  matchesHookIfCondition,
  matchesHookMatcher,
} from "./matcher.js";
import {
  applyBlockingHookReason,
  emptyMergedHookResult,
  mergeHookOutput,
} from "./parseOutput.js";
import { runPromptHook } from "./promptRunner.js";
import { recordHookTrace } from "./traceLog.js";
import type {
  HookAsyncDelivery,
  HookEventName,
  HookExecutionTrace,
  HookHandlerConfig,
  HookJsonOutput,
  HookListEntry,
  HookPayload,
  HookPermissionMode,
  HookRunner,
  HookRunnerOptions,
  HookRunPayloadInput,
  MergedHookResult,
} from "./types.js";

export function describeHookTarget(handler: HookHandlerConfig): string {
  if (handler.type === "command") return handler.command;
  if (handler.type === "http") return handler.url;
  return handler.prompt.length > 96
    ? `${handler.prompt.slice(0, 96)}…`
    : handler.prompt;
}

function dedupeKey(item: ResolvedHookHandlerItem): string {
  const h = item.handler;
  const ifPart = h.if ?? item.groupIf ?? "";
  if (h.type === "command") {
    return `cmd:${h.command}:${item.matcher ?? ""}:${ifPart}`;
  }
  if (h.type === "http") {
    return `http:${h.url}:${item.matcher ?? ""}:${ifPart}`;
  }
  return `${h.type}:${h.prompt}:${h.model ?? ""}:${item.matcher ?? ""}:${ifPart}`;
}

type SingleHandlerRunResult = {
  output?: HookJsonOutput;
  blockedReason?: string;
  error?: string;
  envExports?: Record<string, string>;
  trace: HookExecutionTrace;
};

export async function executeSingleHookHandler(input: {
  event: HookEventName;
  item: Pick<
    ResolvedHookHandlerItem,
    "source" | "filePath" | "matcher" | "handler"
  >;
  workspacePath: string;
  payload: HookPayload;
  extraEnv?: Record<string, string>;
  options: Pick<
    HookRunnerOptions,
    "signal" | "llmClient" | "completePrompt"
  >;
}): Promise<SingleHandlerRunResult> {
  const startedAt = Date.now();
  const handler = input.item.handler;
  const target = describeHookTarget(handler);

  const makeTrace = (
    patch: Omit<
      HookExecutionTrace,
      "id" | "timestamp" | "event" | "source" | "handlerType" | "target" | "matcher" | "durationMs"
    >,
  ): HookExecutionTrace => ({
    id: randomUUID(),
    timestamp: Date.now(),
    event: input.event,
    source: input.item.source,
    handlerType: handler.type,
    target,
    ...(input.item.matcher ? { matcher: input.item.matcher } : {}),
    durationMs: Date.now() - startedAt,
    ...patch,
  });

  if (handler.type === "command") {
    const cwd = input.payload.cwd || input.workspacePath || dirname(input.item.filePath);
    const outcome = await runCommandHook({
      event: input.event,
      command: handler.command,
      cwd,
      workspacePath: input.workspacePath,
      payload: input.payload,
      ...(input.extraEnv ? { extraEnv: input.extraEnv } : {}),
      ...(typeof handler.timeout === "number" ? { timeoutSec: handler.timeout } : {}),
      ...(input.options.signal ? { signal: input.options.signal } : {}),
    });

    if (outcome.kind === "blocked") {
      return {
        blockedReason: outcome.reason,
        trace: makeTrace({
          status: "blocked",
          exitCode: outcome.exitCode,
          decisionSummary: outcome.reason,
        }),
      };
    }

    if (outcome.kind === "error") {
      return {
        error: outcome.message,
        ...(handler.failClosed ? { blockedReason: outcome.message } : {}),
        trace: makeTrace({
          status: outcome.timedOut ? "timeout" : "error",
          exitCode: outcome.exitCode,
          error: outcome.message,
        }),
      };
    }

    const blockedByJson =
      outcome.output.decision === "block" ||
      outcome.output.hookSpecificOutput?.permissionDecision === "deny" ||
      outcome.output.hookSpecificOutput?.decision?.behavior === "deny" ||
      outcome.output.continue === false;
    return {
      output: outcome.output,
      ...(outcome.envExports ? { envExports: outcome.envExports } : {}),
      trace: makeTrace({
        status: blockedByJson ? "blocked" : "ok",
        exitCode: outcome.exitCode,
        ...(outcome.output.reason ||
        outcome.output.hookSpecificOutput?.permissionDecisionReason ||
        outcome.output.stopReason
          ? {
              decisionSummary:
                outcome.output.hookSpecificOutput?.permissionDecisionReason ||
                outcome.output.reason ||
                outcome.output.stopReason,
            }
          : {}),
      }),
    };
  }

  if (handler.type === "http") {
    const outcome = await runHttpHook({
      handler,
      payload: input.payload,
      ...(input.extraEnv ? { env: { ...process.env, ...input.extraEnv } } : {}),
      ...(input.options.signal ? { signal: input.options.signal } : {}),
    });

    if (outcome.kind === "error") {
      return {
        error: outcome.message,
        ...(handler.failClosed ? { blockedReason: outcome.message } : {}),
        trace: makeTrace({
          status: outcome.timedOut ? "timeout" : "error",
          ...(typeof outcome.httpStatus === "number"
            ? { httpStatus: outcome.httpStatus }
            : {}),
          error: outcome.message,
        }),
      };
    }

    const blockedByJson =
      outcome.output.decision === "block" ||
      outcome.output.hookSpecificOutput?.permissionDecision === "deny" ||
      outcome.output.hookSpecificOutput?.decision?.behavior === "deny" ||
      outcome.output.continue === false;

    return {
      output: outcome.output,
      trace: makeTrace({
        status: blockedByJson ? "blocked" : "ok",
        httpStatus: outcome.httpStatus,
        ...(outcome.output.reason ||
        outcome.output.hookSpecificOutput?.permissionDecisionReason
          ? {
              decisionSummary:
                outcome.output.hookSpecificOutput?.permissionDecisionReason ||
                outcome.output.reason,
            }
          : {}),
      }),
    };
  }

  if (handler.type === "prompt") {
    const outcome = await runPromptHook({
      event: input.event,
      handler,
      payload: input.payload,
      ...(input.options.llmClient ? { llmClient: input.options.llmClient } : {}),
      ...(input.options.completePrompt
        ? { completePrompt: input.options.completePrompt }
        : {}),
      ...(input.options.signal ? { signal: input.options.signal } : {}),
    });

    if (outcome.kind === "blocked") {
      return {
        blockedReason: outcome.reason,
        trace: makeTrace({
          status: "blocked",
          decisionSummary: outcome.reason,
        }),
      };
    }
    if (outcome.kind === "error") {
      return {
        error: outcome.message,
        ...(handler.failClosed ? { blockedReason: outcome.message } : {}),
        trace: makeTrace({
          status: outcome.timedOut ? "timeout" : "error",
          error: outcome.message,
        }),
      };
    }
    return {
      output: outcome.output,
      trace: makeTrace({ status: "ok" }),
    };
  }

  const outcome = await runAgentHook({
    event: input.event,
    handler,
    workspacePath: input.workspacePath,
    payload: input.payload,
    ...(input.options.llmClient ? { llmClient: input.options.llmClient } : {}),
    ...(input.options.signal ? { signal: input.options.signal } : {}),
  });

  if (outcome.kind === "blocked") {
    return {
      blockedReason: outcome.reason,
      trace: makeTrace({
        status: "blocked",
        decisionSummary: outcome.reason,
      }),
    };
  }
  if (outcome.kind === "error") {
    return {
      error: outcome.message,
      ...(handler.failClosed ? { blockedReason: outcome.message } : {}),
      trace: makeTrace({
        status: outcome.timedOut ? "timeout" : "error",
        error: outcome.message,
      }),
    };
  }
  return {
    output: outcome.output,
    trace: makeTrace({ status: "ok" }),
  };
}

export function createHookRunner(options: HookRunnerOptions): HookRunner {
  let loaded: LoadedHookConfigs | null = null;
  const workspacePath = options.workspacePath;
  let permissionMode: HookPermissionMode = options.permissionMode ?? "default";
  const envExports: Record<string, string> = {};
  const ranOnceIds = new Set<string>();
  const asyncDeliveries: HookAsyncDelivery[] = [];
  const emitTrace = options.recordTrace ?? recordHookTrace;

  async function ensureLoaded(): Promise<LoadedHookConfigs> {
    if (!loaded) {
      loaded = await loadHookConfigs({
        userDataRoot: options.userDataRoot,
        workspacePath,
      });
    }
    return loaded;
  }

  function buildPayload(
    event: HookEventName,
    partial: HookRunPayloadInput | undefined,
  ): HookPayload {
    const rest = partial ?? {};
    const cwd =
      typeof rest.cwd === "string" && rest.cwd.trim()
        ? rest.cwd
        : workspacePath;
    const sessionId =
      typeof rest.session_id === "string"
        ? rest.session_id
        : options.sessionId ?? "";
    const transcriptPath =
      typeof rest.transcript_path === "string"
        ? rest.transcript_path
        : options.transcriptPath ?? "";
    const mode =
      rest.permission_mode === "default" ||
      rest.permission_mode === "bypassPermissions" ||
      rest.permission_mode === "plan" ||
      rest.permission_mode === "ask"
        ? rest.permission_mode
        : permissionMode;
    return {
      ...rest,
      session_id: sessionId,
      transcript_path: transcriptPath,
      cwd,
      permission_mode: mode,
      hook_event_name: event,
    };
  }

  return {
    async reload(): Promise<void> {
      loaded = await loadHookConfigs({
        userDataRoot: options.userDataRoot,
        workspacePath,
      });
    },

    setPermissionMode(mode: HookPermissionMode): void {
      permissionMode = mode;
    },

    paths() {
      return {
        user: userHooksPath(options.userDataRoot),
        project: projectHooksPath(workspacePath),
        claudeProject: claudeProjectSettingsPath(workspacePath),
        claudeLocal: claudeLocalSettingsPath(workspacePath),
      };
    },

    listEntries(): HookListEntry[] {
      return loaded ? loadedHooksAsListEntries(loaded) : [];
    },

    drainAsyncDeliveries(): HookAsyncDelivery[] {
      if (asyncDeliveries.length === 0) return [];
      return asyncDeliveries.splice(0, asyncDeliveries.length);
    },

    getEnvExports(): Record<string, string> {
      return { ...envExports };
    },

    async run(
      event: HookEventName,
      partialPayload?: HookRunPayloadInput,
    ): Promise<MergedHookResult> {
      const configs = await ensureLoaded();
      let acc = emptyMergedHookResult();
      if (configs.disableAllHooks) return acc;

      const items = configs.byEvent.get(event) ?? [];
      if (items.length === 0) return acc;

      const payload = buildPayload(event, partialPayload);
      const candidates = matcherCandidatesForEvent(event, payload);

      const syncMatched: ResolvedHookHandlerItem[] = [];
      const asyncMatched: ResolvedHookHandlerItem[] = [];
      const seenKeys = new Set<string>();

      for (const item of items) {
        if (!item.enabled) continue;
        if (!matchesHookMatcher(item.matcher, candidates)) continue;
        if (!matchesHookIfCondition(item.groupIf, payload)) continue;
        if (!matchesHookIfCondition(item.handler.if, payload)) continue;

        if (!item.trusted) {
          const skipTrace: HookExecutionTrace = {
            id: randomUUID(),
            timestamp: Date.now(),
            event,
            source: item.source,
            handlerType: item.handler.type,
            target: describeHookTarget(item.handler),
            ...(item.matcher ? { matcher: item.matcher } : {}),
            status: "skipped_untrusted",
            durationMs: 0,
            error: "Project hook file is not trusted yet",
          };
          acc.traces.push(skipTrace);
          emitTrace(skipTrace);
          continue;
        }

        if (item.handler.once && ranOnceIds.has(item.id)) {
          continue;
        }

        const key = dedupeKey(item);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);

        if (item.handler.once) {
          ranOnceIds.add(item.id);
        }

        const isAsync =
          (item.handler.type === "command" || item.handler.type === "http") &&
          item.handler.async === true;
        if (isAsync) {
          asyncMatched.push(item);
        } else {
          syncMatched.push(item);
        }
      }

      for (const item of asyncMatched) {
        const queuedTrace: HookExecutionTrace = {
          id: randomUUID(),
          timestamp: Date.now(),
          event,
          source: item.source,
          handlerType: item.handler.type,
          target: describeHookTarget(item.handler),
          ...(item.matcher ? { matcher: item.matcher } : {}),
          status: "async_queued",
          durationMs: 0,
        };
        acc.traces.push(queuedTrace);
        emitTrace(queuedTrace);

        void executeSingleHookHandler({
          event,
          item,
          workspacePath,
          payload,
          extraEnv: envExports,
          options: {
            ...(options.llmClient ? { llmClient: options.llmClient } : {}),
            ...(options.completePrompt
              ? { completePrompt: options.completePrompt }
              : {}),
          },
        }).then((res) => {
          emitTrace(res.trace);
          if (res.envExports) {
            Object.assign(envExports, res.envExports);
          }
          const additionalContext =
            res.output?.hookSpecificOutput?.additionalContext?.trim();
          const systemMessage =
            res.output?.suppressOutput === true
              ? undefined
              : res.output?.systemMessage?.trim();
          if (additionalContext || systemMessage) {
            asyncDeliveries.push({
              event,
              handlerType: item.handler.type,
              target: describeHookTarget(item.handler),
              ...(additionalContext ? { additionalContext } : {}),
              ...(systemMessage ? { systemMessage } : {}),
              timestamp: Date.now(),
            });
          }
        });
      }

      if (syncMatched.length === 0) return acc;

      for (const item of syncMatched) {
        if (item.handler.statusMessage) {
          options.onStatusMessage?.(item.handler.statusMessage, event);
        }
      }

      const settled = await Promise.all(
        syncMatched.map((item) =>
          executeSingleHookHandler({
            event,
            item,
            workspacePath,
            payload,
            extraEnv: envExports,
            options,
          }),
        ),
      );

      for (const res of settled) {
        acc.traces.push(res.trace);
        emitTrace(res.trace);
        if (res.envExports) {
          Object.assign(envExports, res.envExports);
          acc.envExports = { ...(acc.envExports ?? {}), ...res.envExports };
        }
        if (res.blockedReason) {
          acc = applyBlockingHookReason(acc, event, res.blockedReason);
        } else if (res.output) {
          acc = mergeHookOutput(acc, res.output, event);
        }
      }

      return acc;
    },
  };
}

export async function createTurnHookRunner(
  input: HookRunnerOptions,
): Promise<HookRunner> {
  const runner = createHookRunner(input);
  await runner.reload();
  return runner;
}
