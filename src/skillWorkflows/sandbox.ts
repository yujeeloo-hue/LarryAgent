import { getQuickJS, type QuickJSDeferredPromise, type QuickJSWASMModule } from "quickjs-emscripten";
import { ToolReturnCode } from "../session/returnCodes.js";
import type { JsonObject } from "../session/types.js";
import { validateToolArguments } from "../tools/validateToolArguments.js";
import {
  extractToolResultOutcome,
  isWorkflowToolAllowed,
  normalizeToolArgs,
} from "./toolBridge.js";
import type {
  WorkflowMeta,
  WorkflowRunResult,
  WorkflowStepEvent,
  WorkflowToolExecutor,
  WorkflowTraceStep,
  WorkflowTraceToolCall,
} from "./types.js";

export const WORKFLOW_DEFAULT_MEMORY_LIMIT_BYTES = 32 * 1024 * 1024;
export const WORKFLOW_DEFAULT_STACK_LIMIT_BYTES = 1024 * 1024;
export const WORKFLOW_DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
export const WORKFLOW_DEFAULT_MAX_TOOL_CALLS = 60;
export const WORKFLOW_MAX_SLEEP_MS = 30_000;
const MAX_LOGS = 200;
const MAX_LOG_CHARS = 1000;
const MAX_PREVIEW_CHARS = 300;

let sharedModulePromise: Promise<QuickJSWASMModule> | null = null;

function getSharedQuickJS(): Promise<QuickJSWASMModule> {
  if (!sharedModulePromise) {
    sharedModulePromise = getQuickJS();
  }
  return sharedModulePromise;
}

function applyInputDefaults(
  rawInputs: JsonObject,
  schema?: JsonObject,
): JsonObject {
  const out: JsonObject = { ...rawInputs };
  if (!schema || typeof schema !== "object") return out;
  const props = schema.properties;
  if (!props || typeof props !== "object" || Array.isArray(props)) return out;
  for (const [key, propSchema] of Object.entries(props as Record<string, unknown>)) {
    if (out[key] !== undefined) continue;
    if (
      propSchema &&
      typeof propSchema === "object" &&
      !Array.isArray(propSchema) &&
      "default" in propSchema
    ) {
      out[key] = (propSchema as Record<string, unknown>).default as JsonObject[string];
    }
  }
  return out;
}

function normalizeParsedMeta(raw: unknown, fallbackId: string): WorkflowMeta | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : fallbackId;
  const title = typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : id;
  const description = typeof obj.description === "string" ? obj.description : "";
  const mode = obj.mode === "preflight" ? "preflight" : "full";
  const inputSchema =
    obj.inputSchema && typeof obj.inputSchema === "object" && !Array.isArray(obj.inputSchema)
      ? (obj.inputSchema as JsonObject)
      : undefined;
  return {
    id,
    title,
    description,
    mode,
    ...(inputSchema ? { inputSchema } : {}),
  };
}

function clipPreview(text: string): string {
  const single = text.replace(/\s+/g, " ").trim();
  if (single.length <= MAX_PREVIEW_CHARS) return single;
  return `${single.slice(0, MAX_PREVIEW_CHARS)}…`;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  const clamped = Math.max(0, Math.min(WORKFLOW_MAX_SLEEP_MS, Math.floor(ms)));
  if (clamped === 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("Workflow cancelled during sleep."));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, clamped);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Workflow cancelled during sleep."));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export type ExecuteSandboxOptions = {
  skill: string;
  workflow: string;
  compiledCode: string;
  inputs: JsonObject;
  workspacePath: string;
  platform?: NodeJS.Platform;
  executeTool: WorkflowToolExecutor;
  mocked?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  memoryLimitBytes?: number;
  maxToolCalls?: number;
  onStep?: (event: WorkflowStepEvent) => void;
};

type VmFinishPayload =
  | { ok: true; output: unknown }
  | {
      ok: false;
      errorCode: string;
      errorMessage: string;
      errorDetail?: unknown;
      stack?: string;
    };

export async function executeWorkflowInSandbox(
  options: ExecuteSandboxOptions,
): Promise<WorkflowRunResult> {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? WORKFLOW_DEFAULT_TIMEOUT_MS;
  const maxToolCalls = options.maxToolCalls ?? WORKFLOW_DEFAULT_MAX_TOOL_CALLS;
  const deadline = startedAt + timeoutMs;

  const steps: WorkflowTraceStep[] = [];
  const toolCalls: WorkflowTraceToolCall[] = [];
  const logs: string[] = [];
  const activeSteps: Array<{ label: string; startedAt: number; toolCallStart: number }> = [];
  const completedStepLabels: string[] = [];
  let failedStepLabel: string | undefined;

  const failResult = (
    errorCode: string,
    errorMessage: string,
    errorDetail?: unknown,
  ): WorkflowRunResult => {
    const lastToolCall = toolCalls[toolCalls.length - 1];
    return {
      ok: false,
      skill: options.skill,
      workflow: options.workflow,
      errorCode,
      errorMessage,
      ...(errorDetail !== undefined ? { errorDetail } : {}),
      ...(failedStepLabel ? { failedStep: failedStepLabel } : {}),
      completedSteps: [...completedStepLabels],
      steps,
      toolCalls,
      ...(lastToolCall ? { lastToolCall } : {}),
      logs,
      durationMs: Date.now() - startedAt,
    };
  };

  if (options.signal?.aborted) {
    return failResult("CANCELLED", "Workflow cancelled before start.");
  }

  const runAbort = new AbortController();
  const onParentAbort = () => runAbort.abort();
  options.signal?.addEventListener("abort", onParentAbort, { once: true });

  let timedOut = false;
  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    runAbort.abort();
  }, timeoutMs);

  const quickjs = await getSharedQuickJS();
  const runtime = quickjs.newRuntime();
  runtime.setMemoryLimit(options.memoryLimitBytes ?? WORKFLOW_DEFAULT_MEMORY_LIMIT_BYTES);
  runtime.setMaxStackSize(WORKFLOW_DEFAULT_STACK_LIMIT_BYTES);

  let disposed = false;
  runtime.setInterruptHandler(() => {
    if (disposed || runAbort.signal.aborted) return true;
    if (Date.now() > deadline) {
      timedOut = true;
      runAbort.abort();
      return true;
    }
    return false;
  });

  const vm = runtime.newContext();
  const pendingDeferreds = new Set<QuickJSDeferredPromise>();
  let pendingHostOps = 0;
  let toolCallCount = 0;
  let settled = false;
  let resolveRun!: (result: WorkflowRunResult) => void;
  const runPromise = new Promise<WorkflowRunResult>((resolve) => {
    resolveRun = resolve;
  });

  const finishOnce = (result: WorkflowRunResult): void => {
    if (settled) return;
    settled = true;
    resolveRun(result);
  };

  const drainPendingJobs = (): void => {
    if (disposed || settled) return;
    for (;;) {
      const pending = runtime.executePendingJobs();
      if (pending.error) {
        const dumped = vm.dump(pending.error) as unknown;
        pending.error.dispose();
        const message =
          dumped && typeof dumped === "object" && "message" in dumped
            ? String((dumped as { message?: unknown }).message)
            : String(dumped);
        finishOnce(
          failResult(
            timedOut ? "TIMEOUT" : runAbort.signal.aborted ? "CANCELLED" : "RUNTIME_ERROR",
            timedOut
              ? `Workflow exceeded timeout (${timeoutMs} ms).`
              : runAbort.signal.aborted
                ? "Workflow cancelled."
                : message,
          ),
        );
        return;
      }
      if (pending.value === 0) break;
    }
    if (!settled && pendingHostOps === 0) {
      finishOnce(
        failResult(
          "UNRESOLVED_PROMISE",
          "Workflow exited with an unresolved promise (deadlock).",
        ),
      );
    }
  };

  const onRunAbort = () => {
    if (settled) return;
    finishOnce(
      failResult(
        timedOut ? "TIMEOUT" : "CANCELLED",
        timedOut ? `Workflow exceeded timeout (${timeoutMs} ms).` : "Workflow cancelled.",
      ),
    );
  };
  runAbort.signal.addEventListener("abort", onRunAbort, { once: true });

  const registerHostFn = (
    name: string,
    fn: (...args: import("quickjs-emscripten").QuickJSHandle[]) => import("quickjs-emscripten").QuickJSHandle | void,
  ): void => {
    const handle = vm.newFunction(name, fn);
    vm.setProp(vm.global, name, handle);
    handle.dispose();
  };

  try {
    registerHostFn("__hostLog", (msgHandle) => {
      if (logs.length >= MAX_LOGS) return;
      const raw = msgHandle ? vm.getString(msgHandle) : "";
      logs.push(raw.length > MAX_LOG_CHARS ? `${raw.slice(0, MAX_LOG_CHARS)}…` : raw);
    });

    registerHostFn("__hostStepStart", (labelHandle) => {
      const label = labelHandle ? vm.getString(labelHandle) : "step";
      activeSteps.push({
        label,
        startedAt: Date.now(),
        toolCallStart: toolCalls.length,
      });
      options.onStep?.({
        skill: options.skill,
        workflow: options.workflow,
        step: label,
        status: "running",
        completedCount: completedStepLabels.length,
      });
    });

    registerHostFn("__hostStepEnd", (labelHandle, okHandle, errHandle) => {
      const label = labelHandle ? vm.getString(labelHandle) : "step";
      const ok = okHandle ? Boolean(vm.dump(okHandle)) : true;
      const errMsg = errHandle ? vm.getString(errHandle) : "";
      const popped = activeSteps.pop();
      const stepStart = popped?.startedAt ?? Date.now();
      const toolStart = popped?.toolCallStart ?? toolCalls.length;
      const stepRecord: WorkflowTraceStep = {
        label,
        status: ok ? "ok" : "error",
        durationMs: Date.now() - stepStart,
        toolCalls: Math.max(0, toolCalls.length - toolStart),
        ...(!ok && errMsg ? { errorMessage: errMsg } : {}),
      };
      steps.push(stepRecord);
      if (ok) {
        completedStepLabels.push(label);
      } else if (!failedStepLabel) {
        failedStepLabel = label;
      }
      options.onStep?.({
        skill: options.skill,
        workflow: options.workflow,
        step: label,
        status: ok ? "ok" : "error",
        completedCount: completedStepLabels.length,
      });
    });

    registerHostFn("__hostSleep", (msHandle) => {
      const ms = msHandle ? Number(vm.dump(msHandle)) : 0;
      const deferred = vm.newPromise();
      pendingDeferreds.add(deferred);
      pendingHostOps += 1;
      void sleepAbortable(ms, runAbort.signal).then(
        () => {
          pendingHostOps -= 1;
          pendingDeferreds.delete(deferred);
          if (disposed) return;
          deferred.resolve(vm.undefined);
          drainPendingJobs();
        },
        (err) => {
          pendingHostOps -= 1;
          pendingDeferreds.delete(deferred);
          if (disposed) return;
          const errStr = vm.newString(err instanceof Error ? err.message : String(err));
          deferred.reject(errStr);
          errStr.dispose();
          drainPendingJobs();
        },
      );
      return deferred.handle;
    });

    registerHostFn("__hostCallTool", (nameHandle, argsJsonHandle) => {
      const toolName = nameHandle ? vm.getString(nameHandle) : "";
      const argsRaw = argsJsonHandle ? vm.getString(argsJsonHandle) : "{}";
      const deferred = vm.newPromise();
      pendingDeferreds.add(deferred);
      pendingHostOps += 1;

      void (async () => {
        const callStartedAt = Date.now();
        let parsedArgs: JsonObject = {};
        try {
          parsedArgs = normalizeToolArgs(JSON.parse(argsRaw) as unknown);
        } catch {
          parsedArgs = {};
        }

        const currentStep = activeSteps[activeSteps.length - 1]?.label;
        const callIndex = toolCallCount;
        toolCallCount += 1;

        if (toolCallCount > maxToolCalls) {
          const outcome = {
            ok: false,
            returnCode: ToolReturnCode.PermissionDenied,
            text: `Workflow tool call limit exceeded (max ${maxToolCalls}).`,
            data: null,
          };
          toolCalls.push({
            index: callIndex,
            ...(currentStep ? { step: currentStep } : {}),
            tool: toolName,
            args: parsedArgs,
            returnCode: outcome.returnCode,
            ok: false,
            durationMs: 0,
            resultPreview: clipPreview(outcome.text),
            ...(options.mocked ? { mocked: true } : {}),
          });
          return JSON.stringify(outcome);
        }

        if (!isWorkflowToolAllowed(toolName)) {
          const outcome = {
            ok: false,
            returnCode: ToolReturnCode.PermissionDenied,
            text: `Tool "${toolName}" is not permitted inside a skill workflow.`,
            data: null,
          };
          toolCalls.push({
            index: callIndex,
            ...(currentStep ? { step: currentStep } : {}),
            tool: toolName,
            args: parsedArgs,
            returnCode: outcome.returnCode,
            ok: false,
            durationMs: 0,
            resultPreview: clipPreview(outcome.text),
            ...(options.mocked ? { mocked: true } : {}),
          });
          return JSON.stringify(outcome);
        }

        try {
          const execResult = await options.executeTool(toolName, parsedArgs, {
            signal: runAbort.signal,
          });
          const outcome = extractToolResultOutcome(execResult);
          toolCalls.push({
            index: callIndex,
            ...(currentStep ? { step: currentStep } : {}),
            tool: toolName,
            args: parsedArgs,
            returnCode: outcome.returnCode,
            ok: outcome.ok,
            durationMs: Date.now() - callStartedAt,
            resultPreview: clipPreview(outcome.text),
            ...(options.mocked ? { mocked: true } : {}),
          });
          return JSON.stringify(outcome);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const outcome = {
            ok: false,
            returnCode: ToolReturnCode.GenericFailure,
            text: message,
            data: null,
          };
          toolCalls.push({
            index: callIndex,
            ...(currentStep ? { step: currentStep } : {}),
            tool: toolName,
            args: parsedArgs,
            returnCode: outcome.returnCode,
            ok: false,
            durationMs: Date.now() - callStartedAt,
            resultPreview: clipPreview(message),
            ...(options.mocked ? { mocked: true } : {}),
          });
          return JSON.stringify(outcome);
        }
      })().then(
        (json) => {
          pendingHostOps -= 1;
          pendingDeferreds.delete(deferred);
          if (disposed) return;
          const str = vm.newString(json);
          deferred.resolve(str);
          str.dispose();
          drainPendingJobs();
        },
        (err) => {
          pendingHostOps -= 1;
          pendingDeferreds.delete(deferred);
          if (disposed) return;
          const errStr = vm.newString(err instanceof Error ? err.message : String(err));
          deferred.reject(errStr);
          errStr.dispose();
          drainPendingJobs();
        },
      );

      return deferred.handle;
    });

    registerHostFn("__hostFinish", (payloadHandle) => {
      const raw = payloadHandle ? vm.getString(payloadHandle) : "";
      let parsed: VmFinishPayload;
      try {
        parsed = JSON.parse(raw) as VmFinishPayload;
      } catch {
        finishOnce(failResult("INVALID_RESULT", "Workflow returned non-serializable output."));
        return;
      }
      if (parsed.ok) {
        finishOnce({
          ok: true,
          skill: options.skill,
          workflow: options.workflow,
          output: parsed.output,
          steps,
          toolCalls,
          logs,
          durationMs: Date.now() - startedAt,
        });
      } else {
        if (!failedStepLabel && activeSteps.length > 0) {
          failedStepLabel = activeSteps[activeSteps.length - 1]!.label;
        }
        finishOnce(
          failResult(
            parsed.errorCode || "RUNTIME_ERROR",
            parsed.errorMessage || "Workflow failed.",
            parsed.errorDetail !== undefined ? parsed.errorDetail : parsed.stack,
          ),
        );
      }
    });

    const loadScript = [
      "globalThis.__wfModule = (function() {",
      "  const exports = {};",
      "  const module = { exports };",
      options.compiledCode,
      "  return module.exports;",
      "})();",
      "JSON.stringify(globalThis.__wfModule && globalThis.__wfModule.meta ? globalThis.__wfModule.meta : null);",
    ].join("\n");

    const loadEval = vm.evalCode(loadScript, `${options.workflow}.js`);
    if (loadEval.error) {
      const dumped = vm.dump(loadEval.error) as unknown;
      loadEval.error.dispose();
      const message =
        dumped && typeof dumped === "object" && "message" in dumped
          ? String((dumped as { message?: unknown }).message)
          : String(dumped);
      return failResult("LOAD_ERROR", message);
    }
    const metaJson = vm.getString(loadEval.value);
    loadEval.value.dispose();

    let rawMeta: unknown = null;
    try {
      rawMeta = JSON.parse(metaJson) as unknown;
    } catch {
      rawMeta = null;
    }
    const meta = normalizeParsedMeta(rawMeta, options.workflow);
    if (!meta) {
      return failResult("INVALID_META", 'Workflow must export a valid "meta" object.');
    }

    const effectiveInputs = applyInputDefaults(options.inputs, meta.inputSchema);
    if (meta.inputSchema) {
      const schemaCheck = validateToolArguments(effectiveInputs, meta.inputSchema);
      if (!schemaCheck.ok) {
        return failResult("INVALID_INPUT", schemaCheck.error);
      }
    }

    const inputHandle = vm.newString(JSON.stringify(effectiveInputs));
    vm.setProp(vm.global, "__wfInputJson", inputHandle);
    inputHandle.dispose();

    const wsHandle = vm.newString(options.workspacePath);
    vm.setProp(vm.global, "__wfWorkspacePath", wsHandle);
    wsHandle.dispose();

    const platHandle = vm.newString(options.platform ?? process.platform);
    vm.setProp(vm.global, "__wfPlatform", platHandle);
    platHandle.dispose();

    const runScript = [
      "(function() {",
      "  const mod = globalThis.__wfModule;",
      "  if (!mod || typeof mod.run !== 'function') {",
      "    __hostFinish(JSON.stringify({ ok: false, errorCode: 'MISSING_RUN', errorMessage: 'Workflow does not export a run(ctx) function.' }));",
      "    return;",
      "  }",
      "  const ctx = {",
      "    input: JSON.parse(globalThis.__wfInputJson),",
      "    workspacePath: globalThis.__wfWorkspacePath,",
      "    platform: globalThis.__wfPlatform,",
      "    callTool(name, args) {",
      "      return __hostCallTool(String(name), JSON.stringify(args ?? {})).then((raw) => JSON.parse(raw));",
      "    },",
      "    tools: new Proxy({}, {",
      "      get(_target, prop) {",
      "        if (typeof prop !== 'string') return undefined;",
      "        return (args) => ctx.callTool(prop, args ?? {});",
      "      },",
      "    }),",
      "    async step(label, fn) {",
      "      const name = String(label ?? 'step');",
      "      __hostStepStart(name);",
      "      try {",
      "        const res = await fn();",
      "        __hostStepEnd(name, true, '');",
      "        return res;",
      "      } catch (err) {",
      "        const msg = err && typeof err === 'object' && 'message' in err ? String(err.message) : String(err);",
      "        __hostStepEnd(name, false, msg);",
      "        throw err;",
      "      }",
      "    },",
      "    sleep(ms) {",
      "      return __hostSleep(Number(ms) || 0);",
      "    },",
      "    log(message) {",
      "      __hostLog(typeof message === 'string' ? message : JSON.stringify(message));",
      "    },",
      "    fail(code, message, detail) {",
      "      const err = new Error(String(message ?? code));",
      "      err.__workflowFail = true;",
      "      err.code = String(code ?? 'WORKFLOW_FAILED');",
      "      if (detail !== undefined) err.detail = detail;",
      "      return err;",
      "    },",
      "  };",
      "  Promise.resolve()",
      "    .then(() => mod.run(ctx))",
      "    .then(",
      "      (output) => {",
      "        let payload;",
      "        try {",
      "          payload = JSON.stringify({ ok: true, output: output === undefined ? null : output });",
      "        } catch (serErr) {",
      "          payload = JSON.stringify({ ok: false, errorCode: 'NON_SERIALIZABLE_OUTPUT', errorMessage: String(serErr) });",
      "        }",
      "        __hostFinish(payload);",
      "      },",
      "      (err) => {",
      "        const isFail = Boolean(err && typeof err === 'object' && err.__workflowFail === true);",
      "        const code = isFail && typeof err.code === 'string' ? err.code : 'RUNTIME_ERROR';",
      "        const message = err && typeof err === 'object' && 'message' in err ? String(err.message) : String(err);",
      "        const detail = isFail && 'detail' in err ? err.detail : undefined;",
      "        const stack = !isFail && err && typeof err === 'object' && 'stack' in err ? String(err.stack) : undefined;",
      "        let payload;",
      "        try {",
      "          payload = JSON.stringify({ ok: false, errorCode: code, errorMessage: message, errorDetail: detail, stack });",
      "        } catch {",
      "          payload = JSON.stringify({ ok: false, errorCode: code, errorMessage: message });",
      "        }",
      "        __hostFinish(payload);",
      "      }",
      "    );",
      "})();",
    ].join("\n");

    const runEval = vm.evalCode(runScript, `${options.workflow}.bootstrap.js`);
    if (runEval.error) {
      const dumped = vm.dump(runEval.error) as unknown;
      runEval.error.dispose();
      const message =
        dumped && typeof dumped === "object" && "message" in dumped
          ? String((dumped as { message?: unknown }).message)
          : String(dumped);
      return failResult(
        timedOut ? "TIMEOUT" : runAbort.signal.aborted ? "CANCELLED" : "RUNTIME_ERROR",
        message,
      );
    }
    runEval.value.dispose();

    drainPendingJobs();
    return await runPromise;
  } finally {
    clearTimeout(timeoutTimer);
    options.signal?.removeEventListener("abort", onParentAbort);
    runAbort.signal.removeEventListener("abort", onRunAbort);
    disposed = true;
    for (const deferred of pendingDeferreds) {
      deferred.dispose();
    }
    pendingDeferreds.clear();
    vm.dispose();
    runtime.dispose();
  }
}
