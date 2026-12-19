export type StressConfig = {
  scenario: string;
  turns: number;
  cycles: number;
  fileRepeats: number;
  compactPasses: number;
  workspace: string;
  files: string[];
};

export type MainMetrics = {
  eventLoopP50Ms: number;
  eventLoopP95Ms: number;
  eventLoopP99Ms: number;
  eventLoopMaxMs: number;
  mainHeapUsedMb: number;
  mainRssMb: number;
};

export type CompactResponse = {
  compacted: boolean;
  estimatedTokens: number;
  contextLimitTokens: number;
  triggerTokens: number;
  error?: string;
  messages: Array<{
    id: string;
    role: string;
    createdAt: number;
    parts: Array<{ type: string; [key: string]: unknown }>;
    toolCallId?: string;
  }>;
};

export type CompactFeatureCheck = {
  name: string;
  ok: boolean;
  detail: string;
};

export type CompactSoakResponse = {
  error?: string;
  triggerTokens: number;
  contextLimitTokens: number;
  compactedCount: number;
  mergedCount: number;
  finalTokens: number;
  firstPassMs: number;
  lastPassMs: number;
  maxPassMs: number;
  latencyRatio: number;
  heapStartMb: number;
  heapEndMb: number;
  tools: number;
  features: CompactFeatureCheck[];
  mainMetrics?: MainMetrics;
  passes: Array<{
    pass: number;
    added: number;
    turns: number;
    estimatedTokens: number;
    summaryChars: number;
    ms: number;
    merged: boolean;
    heapMb: number;
  }>;
};

declare global {
  interface Window {
    __stressPhase?: string;
    __stressMark?: string;
    __stressCheckpoint?: string;
    __stressModels?: number;
    __stressFrames?: number[];
    stress: {
      config: () => Promise<StressConfig>;
      mainMetrics: (reset?: boolean) => Promise<MainMetrics>;
      compact: (messages: unknown) => Promise<CompactResponse>;
      compactSoak: (passes: number) => Promise<CompactSoakResponse>;
      finish: (stats: unknown) => Promise<{ ok: boolean }>;
      fail: (message: string) => void;
    };
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function checkpoint(label: string, models: number): Promise<void> {
  window.__stressModels = models;
  window.__stressCheckpoint = label;
  await waitMark(label);
}

export async function waitMark(mark: string): Promise<void> {
  const deadline = performance.now() + 60_000;
  while (performance.now() < deadline) {
    if (window.__stressMark === mark) return;
    await sleep(50);
  }
  throw new Error(`timed out waiting for sampler mark ${mark}`);
}

export function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1));
  return sorted[index] ?? 0;
}

export function summarizeFrames(deltas: number[]): {
  count: number;
  fps: number;
  worstFps: number;
  p95Ms: number;
  maxFrameMs: number;
  longFrames: number;
} {
  const usable = deltas.filter((delta) => delta > 0 && delta < 30_000);
  if (usable.length === 0) {
    return { count: 0, fps: 0, worstFps: 0, p95Ms: 0, maxFrameMs: 0, longFrames: 0 };
  }
  const mean = usable.reduce((sum, delta) => sum + delta, 0) / usable.length;
  const p95 = quantile(usable, 0.95);
  const maxFrame = Math.max(...usable);
  return {
    count: usable.length,
    fps: Math.round((1000 / mean) * 10) / 10,
    worstFps: p95 > 0 ? Math.round((1000 / p95) * 10) / 10 : 0,
    p95Ms: Math.round(p95 * 10) / 10,
    maxFrameMs: Math.round(maxFrame * 10) / 10,
    longFrames: usable.filter((delta) => delta > 50).length,
  };
}

export function mountHost(): HTMLElement {
  const host = document.getElementById("app");
  if (!host) throw new Error("missing #app");
  host.replaceChildren();
  return host;
}
