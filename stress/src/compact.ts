import { summarizeFrames, waitMark } from "./page.ts";

async function measureRendererResponsiveness(durationMs: number): Promise<ReturnType<typeof summarizeFrames>> {
  const frames: number[] = [];
  const started = performance.now();
  let last = started;
  await new Promise<void>((resolve) => {
    const step = (now: number) => {
      frames.push(now - last);
      last = now;
      if (now - started < durationMs) requestAnimationFrame(step);
      else resolve();
    };
    requestAnimationFrame(step);
  });
  return summarizeFrames(frames);
}

async function main(): Promise<void> {
  const config = await window.stress.config();
  const host = document.getElementById("app");
  if (!host) throw new Error("missing #app");
  const log = document.createElement("pre");
  log.style.margin = "0";
  log.style.padding = "24px";
  log.style.whiteSpace = "pre-wrap";
  log.textContent = `Running ${config.compactPasses} compactions…`;
  host.append(log);

  window.__stressPhase = "warmup";
  window.__stressPhase = "warmup-settle";
  await waitMark("warmup");

  window.__stressPhase = "run";
  const result = await window.stress.compactSoak(config.compactPasses);
  if (result.error) throw new Error(result.error);
  const featureLines = (result.features ?? []).map((item) => `${item.ok ? "ok" : "FAIL"}  ${item.name}: ${item.detail}`);
  const passLines = result.passes.map((pass) =>
    `${String(pass.pass).padStart(2, "0")}  turns ${String(pass.turns).padStart(5, " ")}  +${String(pass.added).padStart(4, " ")}  tokens ${String(pass.estimatedTokens).padStart(6, " ")}  summary ${pass.summaryChars}ch  ${String(pass.ms).padStart(5, " ")} ms  heap ${pass.heapMb} MB${pass.merged ? "  merge" : ""}`,
  );
  log.textContent = [...featureLines, "", ...passLines].join("\n");

  window.__stressPhase = "idle";
  const idle = await measureRendererResponsiveness(1500);
  window.__stressPhase = "settle";
  await waitMark("settle");
  await window.stress.finish({
    scenario: "compact",
    ...result,
    idleFrameCount: idle.count,
    idleFps: idle.fps,
    idleWorstFps: idle.worstFps,
  });
}

void main().catch((err: unknown) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  console.error(message);
  window.stress.fail(message);
});
