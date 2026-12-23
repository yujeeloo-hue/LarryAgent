import type { HookEventName, HookPayload } from "./types.js";

export const PLUGIN_HOOK_CIRCUIT_THRESHOLD = 5;

export type PluginHookSourceEntry = {
  pluginDir: string;
  rootDir: string;
  dataDir: string;
  hooksPath: string;
  canObserve: boolean;
  canIntercept: boolean;
  allowFailClosed: boolean;
  extraEnv?: Record<string, string>;
};

export type PluginHookRpcInvokeInput = {
  pluginDir: string;
  serverKey?: string;
  method: string;
  event: HookEventName;
  payload: HookPayload;
  timeoutMs: number;
  signal?: AbortSignal;
};

export type PluginHookRpcInvoker = (
  input: PluginHookRpcInvokeInput,
) => Promise<unknown>;

export type PluginHookCircuitState = {
  hookId: string;
  pluginDir: string;
  failureCount: number;
  circuitOpen: boolean;
  lastError?: string;
};

let pluginHookSources: PluginHookSourceEntry[] = [];
let pluginHookRpcInvoker: PluginHookRpcInvoker | null = null;
const circuitMap = new Map<string, PluginHookCircuitState>();

export function setPluginHookSources(
  sources: readonly PluginHookSourceEntry[],
): void {
  pluginHookSources = sources.map((s) => ({
    ...s,
    ...(s.extraEnv ? { extraEnv: { ...s.extraEnv } } : {}),
  }));
}

export function getPluginHookSources(): readonly PluginHookSourceEntry[] {
  return pluginHookSources;
}

export function setPluginHookRpcInvoker(
  invoker: PluginHookRpcInvoker | null,
): void {
  pluginHookRpcInvoker = invoker;
}

export function getPluginHookRpcInvoker(): PluginHookRpcInvoker | null {
  return pluginHookRpcInvoker;
}

export function isPluginHookCircuitOpen(hookId: string): boolean {
  return circuitMap.get(hookId)?.circuitOpen === true;
}

export function getPluginHookCircuitState(
  hookId: string,
): PluginHookCircuitState | null {
  const s = circuitMap.get(hookId);
  return s ? { ...s } : null;
}

export function recordPluginHookSuccess(
  hookId: string,
  pluginDir: string,
): void {
  circuitMap.set(hookId, {
    hookId,
    pluginDir,
    failureCount: 0,
    circuitOpen: false,
  });
}

export function recordPluginHookFailure(
  hookId: string,
  pluginDir: string,
  error?: string,
): PluginHookCircuitState {
  const prev = circuitMap.get(hookId);
  const failureCount = (prev?.failureCount ?? 0) + 1;
  const next: PluginHookCircuitState = {
    hookId,
    pluginDir,
    failureCount,
    circuitOpen: failureCount >= PLUGIN_HOOK_CIRCUIT_THRESHOLD,
    ...(error ? { lastError: error } : {}),
  };
  circuitMap.set(hookId, next);
  return { ...next };
}

export function resetPluginHookCircuit(
  pluginDir: string,
  hookId?: string,
): void {
  if (hookId) {
    const existing = circuitMap.get(hookId);
    if (existing && existing.pluginDir === pluginDir) {
      circuitMap.set(hookId, {
        hookId,
        pluginDir,
        failureCount: 0,
        circuitOpen: false,
      });
    }
    return;
  }
  for (const [id, state] of circuitMap) {
    if (state.pluginDir === pluginDir) {
      circuitMap.set(id, {
        hookId: id,
        pluginDir,
        failureCount: 0,
        circuitOpen: false,
      });
    }
  }
}

export function listPluginHookCircuitStates(
  pluginDir: string,
): PluginHookCircuitState[] {
  const out: PluginHookCircuitState[] = [];
  for (const state of circuitMap.values()) {
    if (state.pluginDir === pluginDir) {
      out.push({ ...state });
    }
  }
  return out;
}
