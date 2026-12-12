import { frameStats, round } from "./metrics.mjs";

function growth(before, after) {
  if (before == null || after == null) return null;
  return round(after - before);
}

function mean(values) {
  if (values.length === 0) return null;
  return round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function check(name, ok, detail) {
  return { name, ok, detail };
}

function framesFor(samples, phase) {
  return samples.filter((sample) => sample.phase === phase).flatMap((sample) => sample.frames ?? []);
}

export function summarize(samples, monitor) {
  const cpuValues = [];
  let lastSnapAt = -1;
  for (const sample of samples) {
    if ((sample.memoryMb?.privateTotal ?? 0) <= 0) continue;
    const total = sample.cpuPercent?.total;
    if (typeof total !== "number") continue;
    const snapAt = sample.snapshotAt ?? 0;
    if (snapAt > 0 && snapAt === lastSnapAt) continue;
    lastSnapAt = snapAt;
    cpuValues.push(total);
  }
  const runFrames = frameStats(framesFor(samples, "run"));
  const idleFrames = frameStats(framesFor(samples, "idle"));
  return {
    samples: samples.length,
    cpuSampleCount: cpuValues.length,
    fpsRun: runFrames.fps,
    fpsRunWorst: runFrames.worstFps,
    maxFrameRunMs: runFrames.maxFrameMs,
    longFramesRun: runFrames.longFrames,
    fpsIdle: idleFrames.fps,
    fpsIdleWorst: idleFrames.worstFps,
    maxFrameIdleMs: idleFrames.maxFrameMs,
    idleFrameCount: idleFrames.count,
    longFramesIdle: idleFrames.longFrames,
    cpuMean: mean(cpuValues),
    cpuPeak: cpuValues.length === 0 ? null : round(Math.max(...cpuValues)),
    jsHeapWarmupMb: round(monitor.jsHeapWarmupMb),
    jsHeapSettledMb: round(monitor.jsHeapSettledMb),
    jsHeapGrowthMb: growth(monitor.jsHeapWarmupMb, monitor.jsHeapSettledMb),
    privateWarmupMb: round(monitor.privateWarmupMb),
    privateSettledMb: round(monitor.privateSettledMb),
    privateGrowthMb: growth(monitor.privateWarmupMb, monitor.privateSettledMb),
    rendererWarmupMb: round(monitor.rendererWarmupMb),
    rendererSettledMb: round(monitor.rendererSettledMb),
    rendererGrowthMb: growth(monitor.rendererWarmupMb, monitor.rendererSettledMb),
    gpuWarmupMb: round(monitor.gpuWarmupMb),
    gpuSettledMb: round(monitor.gpuSettledMb),
    gpuGrowthMb: growth(monitor.gpuWarmupMb, monitor.gpuSettledMb),
    memoryKind: monitor.memoryKind,
    gc: monitor.gc,
    heapSnapshotPath: monitor.heapSnapshotPath ?? null,
  };
}

function tailGrowth(stats) {
  const tails = (stats.timings ?? []).filter((timing) => /^tail-\d+$/.test(timing.label));
  if (tails.length < 2) return check("tail render stays bounded", true, "fewer than two tail samples");
  const first = tails[0];
  const last = tails[tails.length - 1];
  const limit = Math.max(first.ms * 3, first.ms + 80);
  return check(
    "tail render stays bounded",
    last.ms <= limit,
    `tail ${first.label} ${first.ms} ms, ${last.label} ${last.ms} ms, limit ${Math.round(limit)} ms`,
  );
}

function findCheckpoint(checkpoints, label) {
  return (checkpoints ?? []).find((item) => item.label === label) ?? null;
}

export function buildChecks(scenario, stats, summary, monitor, checkpoints = []) {
  const checks = [
    check("scenario finished", stats?.scenario === scenario, stats?.scenario ? "page reported stats" : "page did not finish"),
    check(
      "frame samples",
      (stats?.idleFrameCount ?? summary.idleFrameCount) >= 10 || summary.fpsRun != null,
      `run fps ${summary.fpsRun ?? "n/a"}, idle fps ${stats?.idleFps ?? summary.fpsIdle ?? "n/a"}, idle frames ${stats?.idleFrameCount ?? summary.idleFrameCount}`,
    ),
    check(
      "cpu usage bounded",
      summary.cpuMean != null && summary.cpuSampleCount >= 2 && summary.cpuMean < 400,
      summary.cpuMean == null
        ? "process cpu was not sampled"
        : `mean ${summary.cpuMean}% (${summary.cpuSampleCount} intervals), peak ${summary.cpuPeak}%`,
    ),
    check(
      "memory samples",
      summary.jsHeapSettledMb != null && summary.privateSettledMb != null,
      `js heap settled ${summary.jsHeapSettledMb ?? "n/a"} MB, ${summary.memoryKind} settled ${summary.privateSettledMb ?? "n/a"} MB`,
    ),
  ];
  if (!monitor.gc) checks.push(check("garbage collected before retained heap", false, "HeapProfiler.collectGarbage failed"));

  if (scenario === "conversation" && stats) {
    const missing = (stats.catalog ?? []).filter((name) => !(stats.toolsSeen ?? []).includes(name));
    const passes = stats.compactions ?? [];
    const compactedPasses = passes.filter((pass) => pass.compacted);
    checks.push(check(
      "transcript is 480 turns",
      stats.turns >= 480,
      `${stats.turns} turns, ${stats.newTaskCount ?? 0} new-task dividers`,
    ));
    checks.push(check(
      "tool coverage",
      missing.length === 0,
      missing.length === 0 ? `${(stats.toolsSeen ?? []).length} tools` : `missing ${missing.join(", ")}`,
    ));
    checks.push(check(
      "streaming frame rate",
      (stats.streamChunks ?? 0) >= 50 && (stats.streamFps ?? 0) >= 24,
      `${stats.streamChunks ?? 0} chunks in ${stats.streamDurationMs ?? 0} ms, fps ${stats.streamFps ?? "n/a"} (worst 5% ${stats.streamWorstFps ?? "n/a"}, max frame ${stats.streamMaxFrameMs ?? "n/a"} ms)`,
    ));
    checks.push(check(
      "loadEarlier incremental pagination",
      !stats.loadEarlierError && (stats.loadEarlierPages ?? 0) >= 8 && (stats.loadEarlierP95Ms ?? 99_999) < 1_500,
      stats.loadEarlierError
        ? `failed after ${stats.loadEarlierPages ?? 0} page(s): ${stats.loadEarlierError}`
        : `${stats.loadEarlierPages ?? 0} pages, p95 ${stats.loadEarlierP95Ms ?? "n/a"} ms, max ${stats.loadEarlierMaxMs ?? "n/a"} ms`,
    ));
    checks.push(check(
      "compaction ran",
      compactedPasses.length >= 1 && stats.markerCount >= 1,
      `${compactedPasses.length} passes, markers=${stats.markerCount}, final tokens=${stats.estimatedTokens}`,
    ));
    checks.push(check(
      "model window stayed under the trigger",
      typeof stats.estimatedTokens === "number" && typeof stats.triggerTokens === "number" && stats.estimatedTokens < stats.triggerTokens,
      `${stats.estimatedTokens} < ${stats.triggerTokens}`,
    ));
    checks.push(check(
      "full 480-turn render stays bounded",
      typeof stats.fullRenderMs === "number" && stats.fullRenderMs < 10_000,
      `full render ${stats.fullRenderMs ?? "n/a"} ms, dom nodes ${stats.domNodesFull ?? "n/a"} (during scroll ${stats.domNodesDuringScroll ?? "n/a"})`,
    ));
    checks.push(tailGrowth(stats));
    const idleFps = stats.idleFps ?? summary.fpsIdle;
    const idleWorst = stats.idleWorstFps ?? summary.fpsIdleWorst;
    checks.push(check(
      "full 480-turn scroll frame rate",
      (stats.scrollSpanPx ?? 0) > 5_000 && (stats.idleFrameCount ?? 0) >= 30 && idleFps != null && idleFps >= 30 && idleWorst != null && idleWorst >= 15,
      `span ${stats.scrollSpanPx ?? 0}px, fps ${idleFps ?? "n/a"}, worst 5% ${idleWorst ?? "n/a"} fps, max frame ${stats.idleMaxFrameMs ?? "n/a"} ms, long frames ${stats.idleLongFrames ?? 0}`,
    ));
    const after1 = findCheckpoint(checkpoints, "after-unmount-1");
    const after2 = findCheckpoint(checkpoints, "after-unmount-2");
    if (after1 && after2 && after1.jsHeapMb != null && after2.jsHeapMb != null) {
      const heapDelta = round(after2.jsHeapMb - after1.jsHeapMb);
      const rendererDelta = after1.rendererMb != null && after2.rendererMb != null
        ? round(after2.rendererMb - after1.rendererMb)
        : null;
      checks.push(check(
        "repeat mount/unmount leak slope",
        heapDelta < 15 && (rendererDelta == null || rendererDelta < 25),
        `unmount1->unmount2 jsHeap ${heapDelta} MB, renderer ${rendererDelta ?? "n/a"} MB`,
      ));
    }
    if (summary.jsHeapGrowthMb != null) {
      checks.push(check(
        "retained heap after the view is released",
        summary.jsHeapGrowthMb < 60,
        `js heap grew ${summary.jsHeapGrowthMb} MB after GC`,
      ));
    }
    if (summary.rendererGrowthMb != null) {
      checks.push(check(
        "renderer memory after the view is released",
        summary.rendererGrowthMb < 160,
        `renderer grew ${summary.rendererGrowthMb} MB; gpu ${summary.gpuGrowthMb ?? "n/a"} MB; process ${summary.privateGrowthMb ?? "n/a"} MB`,
      ));
    }
  }

  if (scenario === "devmode" && stats) {
    checks.push(check(
      "editor models released",
      stats.modelEnd === stats.modelBaseline,
      `baseline ${stats.modelBaseline}, peak ${stats.modelPeak}, end ${stats.modelEnd}`,
    ));
    checks.push(check(
      "open, edit, save, discard, and diff completed",
      stats.openCount > 0 && stats.closeCount > 0 && (stats.editCount ?? 0) > 0 && (stats.saveCount ?? 0) > 0 && (stats.discardCount ?? 0) > 0 && (stats.diffCount ?? 0) > 0,
      `open p95 ${stats.openP95Ms} ms, save p95 ${stats.saveP95Ms} ms, diff p95 ${stats.diffP95Ms} ms, close p95 ${stats.closeP95Ms} ms (edits=${stats.editCount}, saves=${stats.saveCount}, discards=${stats.discardCount}, diffs=${stats.diffCount})`,
    ));
    checks.push(check(
      "30-tab stack and rapid burst close",
      (stats.stackedPeak ?? 0) >= 25 && (stats.burstTabs ?? 0) >= 25 && (stats.burstCloseMs ?? 99_999) < 15_000,
      `stacked ${stats.stackedPeak ?? 0} models, burst closed ${stats.burstTabs ?? 0} tabs in ${stats.burstCloseMs ?? "n/a"} ms`,
    ));
    checks.push(check(
      "openAgentFile enforces 5-tab cap",
      (stats.agentFilesOpened ?? 0) >= 10 && (stats.agentPeakTabs ?? 99) <= 5,
      `opened ${stats.agentFilesOpened ?? 0} agent files, peak open tabs ${stats.agentPeakTabs ?? "n/a"}`,
    ));
    checks.push(check(
      "large file scroll frame rate",
      (stats.idleFrameCount ?? 0) >= 20 && (stats.idleFps ?? 0) >= 30 && (stats.idleWorstFps ?? 0) >= 20,
      `fps ${stats.idleFps ?? "n/a"}, worst 5% ${stats.idleWorstFps ?? "n/a"} fps, max frame ${stats.idleMaxFrameMs ?? "n/a"} ms`,
    ));
    const c4 = findCheckpoint(checkpoints, "cycle-4");
    const cLast = findCheckpoint(checkpoints, `cycle-${stats.cycles}`);
    if (c4 && cLast && c4 !== cLast && c4.jsHeapMb != null && cLast.jsHeapMb != null) {
      const spanCycles = Math.max(1, stats.cycles - 4);
      const heapDelta = round(cLast.jsHeapMb - c4.jsHeapMb);
      const rendererDelta = c4.rendererMb != null && cLast.rendererMb != null
        ? round(cLast.rendererMb - c4.rendererMb)
        : null;
      const rendererPerCycle = rendererDelta != null ? round(rendererDelta / spanCycles) : null;
      checks.push(check(
        "steady-state cycle memory slope",
        heapDelta < 15 && (rendererPerCycle == null || rendererPerCycle < 4),
        `cycle-4 -> cycle-${stats.cycles}: jsHeap ${heapDelta} MB, renderer ${rendererDelta ?? "n/a"} MB (${rendererPerCycle ?? "n/a"} MB/cycle)`,
      ));
    }
    if (summary.jsHeapGrowthMb != null) {
      checks.push(check(
        "retained heap after tabs close (editor alive)",
        summary.jsHeapGrowthMb < 80,
        `js heap grew ${summary.jsHeapGrowthMb} MB after GC`,
      ));
    }
    if (summary.rendererGrowthMb != null) {
      checks.push(check(
        "renderer memory after tabs close (editor alive)",
        summary.rendererGrowthMb < 220,
        `renderer grew ${summary.rendererGrowthMb} MB; gpu ${summary.gpuGrowthMb ?? "n/a"} MB; process ${summary.privateGrowthMb ?? "n/a"} MB`,
      ));
    }
  }

  if (scenario === "compact" && stats) {
    const rows = stats.passes ?? [];
    const over = rows.filter((pass) => pass.estimatedTokens >= stats.triggerTokens);
    const minSummaryChars = rows.length === 0 ? 0 : Math.min(...rows.map((pass) => pass.summaryChars ?? 0));
    for (const feature of stats.features ?? []) {
      checks.push(check(feature.name, feature.ok, feature.detail));
    }
    checks.push(check(
      "fifty compactions",
      stats.compactedCount >= 50 && rows.length >= 50,
      `${stats.compactedCount} compactions over ${rows[rows.length - 1]?.turns ?? 0} turns`,
    ));
    checks.push(check(
      "later passes merge the previous summary",
      stats.mergedCount >= 49 && minSummaryChars >= 1_000,
      `${stats.mergedCount} merged passes, min summary ${minSummaryChars} chars`,
    ));
    checks.push(check(
      "every compacted window stays under the trigger",
      over.length === 0 && stats.finalTokens < stats.triggerTokens,
      over.length === 0 ? `final ${stats.finalTokens} < ${stats.triggerTokens}` : over.map((pass) => `${pass.pass}:${pass.estimatedTokens}`).join(" "),
    ));
    checks.push(check(
      "compact pass latency scaling",
      typeof stats.maxPassMs === "number" && stats.maxPassMs < 5_000 && (stats.latencyRatio ?? 99) <= 8,
      `pass1 ${stats.firstPassMs ?? "n/a"} ms -> pass${rows.length} ${stats.lastPassMs ?? "n/a"} ms (${stats.latencyRatio ?? "n/a"}x), max ${stats.maxPassMs} ms`,
    ));
    if (stats.mainMetrics) {
      checks.push(check(
        "main process event loop lag reported",
        Number.isFinite(stats.mainMetrics.eventLoopP99Ms),
        `p50 ${stats.mainMetrics.eventLoopP50Ms} ms, p95 ${stats.mainMetrics.eventLoopP95Ms} ms, p99 ${stats.mainMetrics.eventLoopP99Ms} ms, max ${stats.mainMetrics.eventLoopMaxMs} ms`,
      ));
    }
    checks.push(check(
      "tool-diverse input",
      stats.tools >= 80,
      `${stats.tools} tools in the generated turns`,
    ));
  }
  return checks;
}

export function stripSamples(samples) {
  return samples.map((sample) => {
    const { frames, ...rest } = sample;
    return rest;
  });
}
