import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";
import esbuild from "esbuild";
import { build } from "vite";
import { captureHeapSnapshot, connectCdp, evaluate } from "./cdp.mjs";
import { measureWorkers } from "./workers.mjs";
import { OsSampler, frameStats, round } from "./metrics.mjs";
import { buildChecks, stripSamples, summarize } from "./report.mjs";

const stressDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(stressDir);
const require = createRequire(import.meta.url);
const electronPath = require("electron");

const FRAME_PROBE = `(() => {
  if (window.__stressFrames) return true;
  window.__stressFrames = [];
  let last = performance.now();
  const loop = (now) => {
    window.__stressFrames.push(now - last);
    if (window.__stressFrames.length > 360) {
      window.__stressFrames.splice(0, window.__stressFrames.length - 360);
    }
    last = now;
    window.__stressRaf = requestAnimationFrame(loop);
  };
  window.__stressRaf = requestAnimationFrame(loop);
  return true;
})()`;

const READ_PROBE = `(() => {
  const frames = window.__stressFrames || [];
  window.__stressFrames = [];
  return {
    phase: window.__stressPhase || "boot",
    mark: window.__stressMark || "",
    checkpoint: window.__stressCheckpoint || "",
    models: window.__stressModels ?? null,
    frames,
  };
})()`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function killTree(pid) {
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  try { process.kill(pid, "SIGKILL"); } catch {}
}

function writeCorpus(dir) {
  mkdirSync(dir, { recursive: true });
  const batchDir = join(dir, "files");
  mkdirSync(batchDir, { recursive: true });
  const lines = (count, body) => Array.from({ length: count }, (_, index) => body(index)).join("\n");
  writeFileSync(join(dir, "small.ts"), lines(40, (index) => `export const value${index} = ${index};`));
  writeFileSync(join(dir, "medium.ts"), lines(400, (index) => `export function f${index}(n: number) { return n + ${index}; }`));
  writeFileSync(join(dir, "large.ts"), lines(2000, (index) => `export function g${index}(n: number) { return n * ${index % 17}; }`));
  writeFileSync(join(dir, "huge.ts"), lines(8000, (index) => `export function h${index}(a: number, b: number): number { return (a + ${index}) ^ b; }`));
  writeFileSync(join(dir, "widget.cpp"), lines(400, (index) => `int widget_${index}() { return ${index}; }`));
  writeFileSync(join(dir, "script.lua"), lines(80, (index) => `local function step_${index}() return ${index} end`));
  writeFileSync(join(dir, "notes.md"), lines(120, (index) => `- note ${index} about the editor buffer`));
  for (let i = 0; i < 24; i += 1) {
    const pad = String(i).padStart(2, "0");
    if (i % 3 === 0) {
      writeFileSync(join(batchDir, `batch-${pad}.ts`), lines(160, (n) => `export const mod_${pad}_${n} = ${n + i};`));
    } else if (i % 3 === 1) {
      writeFileSync(join(batchDir, `batch-${pad}.cpp`), lines(160, (n) => `int batch_${pad}_${n}() { return ${n + i}; }`));
    } else {
      writeFileSync(join(batchDir, `batch-${pad}.lua`), lines(120, (n) => `local function lua_${pad}_${n}() return ${n + i} end`));
    }
  }
}

const resolveTs = {
  name: "resolve-ts",
  setup(build) {
    build.onResolve({ filter: /\.js$/ }, (args) => {
      if (!args.path.startsWith(".")) return null;
      const candidate = resolvePath(args.resolveDir, args.path.replace(/\.js$/, ".ts"));
      if (existsSync(candidate)) return { path: candidate };
      return null;
    });
  },
};

async function prepareBundles() {
  if (process.env.STRESS_SKIP_BUILD === "1") {
    console.log("[stress] skipping build");
    return;
  }
  console.log("[stress] bundling compaction driver");
  await esbuild.build({
    entryPoints: [join(stressDir, "src", "compactDriver.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    outfile: join(stressDir, "dist-main", "compact.cjs"),
    plugins: [resolveTs],
    external: ["electron"],
    logLevel: "warning",
  });
  console.log("[stress] bundling scenario pages");
  await build({ configFile: join(stressDir, "vite.config.mjs"), logLevel: "info" });
}

function attachLines(stream, onLine) {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) onLine(line);
  });
}

async function waitForPage(port, scenario) {
  const needle = scenario === "devmode" ? "devmode.html" : scenario === "compact" ? "compact.html" : "conversation.html";
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (response.ok) {
        const pages = await response.json();
        const page = pages.find((entry) => entry.type === "page" && String(entry.url || "").includes(needle));
        if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
      }
    } catch {}
    await sleep(200);
  }
  throw new Error("timed out waiting for the stress page debugger");
}

async function readHeap(cdp, collect) {
  if (collect) {
    await cdp.send("HeapProfiler.collectGarbage");
    await sleep(120);
    await cdp.send("HeapProfiler.collectGarbage");
  }
  const result = await cdp.send("Performance.getMetrics");
  const metric = (result.metrics ?? []).find((item) => item.name === "JSHeapUsedSize");
  return typeof metric?.value === "number" ? metric.value / (1024 * 1024) : null;
}

function shouldDumpSnapshot(scenario, monitor) {
  if (process.env.STRESS_HEAP_SNAPSHOT === "1") return true;
  if (monitor.jsHeapWarmupMb != null && monitor.jsHeapSettledMb != null) {
    const heapLimit = scenario === "devmode" ? 80 : 60;
    if (monitor.jsHeapSettledMb - monitor.jsHeapWarmupMb >= heapLimit) return true;
  }
  if (monitor.rendererWarmupMb != null && monitor.rendererSettledMb != null) {
    const rendererLimit = scenario === "devmode" ? 220 : 160;
    if (monitor.rendererSettledMb - monitor.rendererWarmupMb >= rendererLimit) return true;
  }
  return false;
}

async function runScenario(scenario) {
  const startedAt = new Date().toISOString();
  const root = mkdtempSync(join(tmpdir(), "jellybot-stress-"));
  const workspace = join(root, "workspace");
  const userData = join(root, "user-data");
  writeCorpus(workspace);
  mkdirSync(userData, { recursive: true });
  const port = await freePort();
  const child = spawn(electronPath, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userData}`,
    "--enable-precise-memory-info",
    stressDir,
  ], {
    cwd: repoRoot,
    env: {
      ...process.env,
      STRESS_SCENARIO: scenario,
      STRESS_WORKSPACE: workspace,
      STRESS_TURNS: process.env.STRESS_TURNS || "480",
      STRESS_CYCLES: process.env.STRESS_CYCLES || "12",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let debuggerUrl = "";
  let pageEvent = null;
  let failure = "";
  let resolveDebugger = () => {};
  let rejectDebugger = () => {};
  const debuggerReady = new Promise((resolve, reject) => {
    resolveDebugger = resolve;
    rejectDebugger = reject;
  });
  const debuggerTimer = setTimeout(() => rejectDebugger(new Error("timed out waiting for DevTools")), 30_000);
  const noteDebugger = (line) => {
    const match = line.match(/(?:DevTools|Debugger) listening on (ws:\/\/\S+)/);
    if (!match || debuggerUrl) return;
    debuggerUrl = match[1];
    clearTimeout(debuggerTimer);
    resolveDebugger(debuggerUrl);
  };
  attachLines(child.stderr, (line) => {
    if (line.trim()) console.error(`[electron] ${line}`);
    noteDebugger(line);
  });
  attachLines(child.stdout, (line) => {
    noteDebugger(line);
    if (line.startsWith("STRESS_EVENT ")) {
      try { pageEvent = JSON.parse(line.slice("STRESS_EVENT ".length)); } catch {}
      return;
    }
    if (line.trim()) console.log(line);
  });

  const samples = [];
  const monitor = {
    jsHeapWarmupMb: null,
    jsHeapSettledMb: null,
    privateWarmupMb: null,
    privateSettledMb: null,
    rendererWarmupMb: null,
    rendererSettledMb: null,
    gpuWarmupMb: null,
    gpuSettledMb: null,
    memoryKind: "private",
    gc: true,
    heapSnapshotPath: null,
  };
  let sampler = null;
  let cdp = null;
  let warmupPrivateReading = null;
  let settlePrivateReading = null;
  const checkpoints = [];
  let lastCheckpoint = "";
  const wall = setTimeout(() => {
    failure = failure || "scenario exceeded 15 minutes";
    killTree(child.pid);
  }, 15 * 60_000);

  try {
    await debuggerReady;
    const pageUrl = await waitForPage(port, scenario);
    cdp = connectCdp(pageUrl);
    await cdp.ready;
    await cdp.send("Runtime.enable");
    await cdp.send("Performance.enable");
    await cdp.send("HeapProfiler.enable");
    await evaluate(cdp, FRAME_PROBE);
    sampler = new OsSampler(child.pid);
    monitor.memoryKind = sampler.memoryKind;
    const started = Date.now();
    while (!pageEvent && !failure) {
      if (child.exitCode != null) {
        failure = failure || `electron exited (${child.exitCode}) before the scenario finished`;
        break;
      }
      const snap = await evaluate(cdp, READ_PROBE);
      const os = sampler.sample();
      let jsHeap = null;
      try { jsHeap = await readHeap(cdp, false); } catch {}
      const frames = frameStats(snap?.frames || []);
      const sample = {
        t: Date.now() - started,
        phase: snap?.phase || "boot",
        fps: frames.fps,
        frameP95Ms: frames.p95Ms,
        longFrames: frames.longFrames,
        frames: snap?.frames || [],
        cpuPercent: os.cpu,
        snapshotAt: os.snapshotAt,
        memoryMb: { ...(os.memoryMb ?? {}), jsHeap: round(jsHeap) },
      };
      samples.push(sample);
      if (snap?.checkpoint && snap.checkpoint !== lastCheckpoint && snap.mark !== snap.checkpoint) {
        try {
          const jsHeapAtMark = await readHeap(cdp, true);
          const memory = sampler.memoryMb();
          const workers = scenario === "devmode" ? await measureWorkers(port) : [];
          const workerTotal = round(workers.reduce((sum, item) => sum + (item.heapMb ?? 0), 0));
          checkpoints.push({
            label: snap.checkpoint,
            t: sample.t,
            models: snap.models,
            jsHeapMb: round(jsHeapAtMark),
            rendererMb: memory?.privateRenderer ?? null,
            gpuMb: memory?.privateGpu ?? null,
            privateMb: memory?.privateTotal ?? null,
            workerHeapMb: workerTotal,
            workers,
          });
          lastCheckpoint = snap.checkpoint;
          const workerText = workers.map((item) => `${item.title}=${item.heapMb ?? "n/a"}`).join(" ");
          console.log(`[stress] checkpoint ${snap.checkpoint} models=${snap.models ?? "n/a"} heap=${round(jsHeapAtMark) ?? "n/a"}MB renderer=${memory?.privateRenderer ?? "n/a"}MB workers=${workerTotal ?? 0}MB ${workerText}`);
          await evaluate(cdp, `window.__stressMark = ${JSON.stringify(snap.checkpoint)}`);
        } catch (err) {
          failure = failure || (err instanceof Error ? err.message : String(err));
        }
      }
      if (sample.phase === "warmup-settle" && snap?.mark !== "warmup") {
        try {
          if (monitor.jsHeapWarmupMb == null) monitor.jsHeapWarmupMb = await readHeap(cdp, true);
          const warmupMemory = sampler.memoryMb();
          const warmupPrivate = warmupMemory?.privateTotal ?? null;
          if (warmupPrivate != null && monitor.privateWarmupMb == null) {
            if (warmupPrivateReading != null && Math.abs(warmupPrivate - warmupPrivateReading) < 48) {
              monitor.privateWarmupMb = warmupPrivate;
              monitor.rendererWarmupMb = warmupMemory.privateRenderer ?? null;
              monitor.gpuWarmupMb = warmupMemory.privateGpu ?? null;
            }
            warmupPrivateReading = warmupPrivate;
          }
          if (sample.t > 20_000 && monitor.privateWarmupMb == null && warmupMemory) {
            monitor.privateWarmupMb = warmupPrivate;
            monitor.rendererWarmupMb = warmupMemory.privateRenderer ?? null;
            monitor.gpuWarmupMb = warmupMemory.privateGpu ?? null;
          }
          if (monitor.jsHeapWarmupMb != null && (monitor.privateWarmupMb != null || sample.t > 20_000)) {
            await evaluate(cdp, `window.__stressMark = "warmup"`);
          }
        } catch (err) {
          monitor.gc = false;
          failure = err instanceof Error ? err.message : String(err);
        }
      }
      if (sample.phase === "settle" && snap?.mark !== "settle") {
        try {
          if (monitor.jsHeapSettledMb == null) monitor.jsHeapSettledMb = await readHeap(cdp, true);
          const settledMemory = sampler.memoryMb();
          const settledPrivate = settledMemory?.privateTotal ?? null;
          if (settledPrivate != null && monitor.privateSettledMb == null) {
            if (settlePrivateReading != null && Math.abs(settledPrivate - settlePrivateReading) < 48) {
              monitor.privateSettledMb = settledPrivate;
              monitor.rendererSettledMb = settledMemory.privateRenderer ?? null;
              monitor.gpuSettledMb = settledMemory.privateGpu ?? null;
            }
            settlePrivateReading = settledPrivate;
          }
          if (sample.t > 20_000 && monitor.privateSettledMb == null && settledMemory) {
            monitor.privateSettledMb = settledPrivate;
            monitor.rendererSettledMb = settledMemory.privateRenderer ?? null;
            monitor.gpuSettledMb = settledMemory.privateGpu ?? null;
          }
          if (monitor.jsHeapSettledMb != null && (monitor.privateSettledMb != null || sample.t > 20_000)) {
            if (shouldDumpSnapshot(scenario, monitor) && !monitor.heapSnapshotPath) {
              const outDir = join(stressDir, "out");
              mkdirSync(outDir, { recursive: true });
              const stamp = startedAt.replace(/[:.]/g, "-");
              const snapPath = join(outDir, `${scenario}-${stamp}.heapsnapshot`);
              console.log(`[stress] capturing heap snapshot -> ${snapPath}`);
              await captureHeapSnapshot(cdp, snapPath);
              monitor.heapSnapshotPath = snapPath;
            }
            await evaluate(cdp, `window.__stressMark = "settle"`);
          }
        } catch (err) {
          monitor.gc = false;
          failure = err instanceof Error ? err.message : String(err);
        }
      }
      const heap = sample.memoryMb.jsHeap ?? "n/a";
      const cpu = sample.cpuPercent?.total ?? "n/a";
      console.log(`[stress] ${scenario} ${sample.phase} fps=${sample.fps ?? "n/a"} cpu=${cpu}% heap=${heap}MB private=${sample.memoryMb.privateTotal ?? "n/a"}MB`);
      await sleep(500);
    }
  } catch (err) {
    failure = failure || (err instanceof Error ? err.message : String(err));
    killTree(child.pid);
  } finally {
    clearTimeout(wall);
    sampler?.stop();
    cdp?.close();
    if (child.exitCode == null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      setTimeout(() => killTree(child.pid), 5_000);
      await Promise.race([exited, sleep(8_000)]);
    }
    rmSync(root, { recursive: true, force: true });
  }

  if (pageEvent?.type === "fail") failure = failure || pageEvent.message;
  const stats = pageEvent?.type === "done" ? pageEvent.stats : null;
  if (!stats && !failure) failure = "scenario produced no result";
  const summary = summarize(samples, monitor);
  const checks = buildChecks(scenario, stats, summary, monitor, checkpoints);
  if (failure) checks.unshift({ name: "scenario error", ok: false, detail: failure });
  const report = {
    scenario,
    startedAt,
    finishedAt: new Date().toISOString(),
    notes: [
      "CPU percent is one core = 100 and is computed from OS snapshot timestamps.",
      "Frame rate is requestAnimationFrame on the visible window.",
      "Retained memory is sampled after HeapProfiler.collectGarbage.",
      scenario === "devmode"
        ? "Dev Mode opens, edits, saves, discards dirty tabs, toggles side-by-side diff, stacks 30 tabs, burst-closes, and tests openAgentFile eviction. clangd, tsserver and EmmyLua are not started."
        : scenario === "compact"
          ? "Compaction soak appends realistic multi-iteration tool turns until iterationProtectV1 fires 50 times with ~3KB summaries, plus dedicated checks for plan pin, new-task floor, provider usage trigger, hard truncate, and deterministic fallback."
          : "Conversation grows to 480 diverse turns, runs live streaming, loadEarlier pagination, one compaction, full 480-turn scrolling, and repeat mount/unmount leak check.",
    ],
    summary,
    checks,
    stats,
    checkpoints,
    samples: stripSamples(samples),
  };
  return report;
}

function printReport(report) {
  console.log(`\n[stress] ${report.scenario}`);
  const summary = report.summary;
  console.log(`  fps run ${summary.fpsRun ?? "n/a"} (worst 5% ${summary.fpsRunWorst ?? "n/a"}, max ${summary.maxFrameRunMs ?? "n/a"} ms)`);
  console.log(`  fps idle ${summary.fpsIdle ?? "n/a"} (worst 5% ${summary.fpsIdleWorst ?? "n/a"}, max ${summary.maxFrameIdleMs ?? "n/a"} ms)`);
  console.log(`  cpu mean ${summary.cpuMean ?? "n/a"}%  peak ${summary.cpuPeak ?? "n/a"}% (${summary.cpuSampleCount} intervals)`);
  console.log(`  js heap ${summary.jsHeapWarmupMb ?? "n/a"} -> ${summary.jsHeapSettledMb ?? "n/a"} MB (${summary.jsHeapGrowthMb ?? "n/a"})`);
  console.log(`  renderer ${summary.rendererWarmupMb ?? "n/a"} -> ${summary.rendererSettledMb ?? "n/a"} MB (${summary.rendererGrowthMb ?? "n/a"})`);
  console.log(`  gpu ${summary.gpuWarmupMb ?? "n/a"} -> ${summary.gpuSettledMb ?? "n/a"} MB (${summary.gpuGrowthMb ?? "n/a"})`);
  console.log(`  ${summary.memoryKind} ${summary.privateWarmupMb ?? "n/a"} -> ${summary.privateSettledMb ?? "n/a"} MB (${summary.privateGrowthMb ?? "n/a"})`);
  if (summary.heapSnapshotPath) {
    console.log(`  heap snapshot ${summary.heapSnapshotPath}`);
  }
  if (report.stats?.mainMetrics) {
    const mm = report.stats.mainMetrics;
    console.log(`  main event-loop p50 ${mm.eventLoopP50Ms} ms  p95 ${mm.eventLoopP95Ms} ms  p99 ${mm.eventLoopP99Ms} ms  max ${mm.eventLoopMaxMs} ms`);
  }
  for (const item of report.checks) {
    console.log(`  ${item.ok ? "ok" : "FAIL"}  ${item.name}: ${item.detail}`);
  }
  if (report.stats?.passes?.length) {
    console.log("  passes:");
    for (const pass of report.stats.passes) {
      if (pass.pass !== 1 && pass.pass % 10 !== 0 && pass.pass !== report.stats.passes.length) continue;
      console.log(`    ${pass.pass}  turns ${pass.turns}  tokens ${pass.estimatedTokens}  summary ${pass.summaryChars}ch  ${pass.ms} ms  heap ${pass.heapMb} MB${pass.merged ? "  merge" : ""}`);
    }
  }
  if (report.checkpoints?.length) {
    console.log("  checkpoints:");
    for (const mark of report.checkpoints) {
      console.log(`    ${mark.label}  renderer ${mark.rendererMb ?? "n/a"} MB  page heap ${mark.jsHeapMb ?? "n/a"} MB  workers ${mark.workerHeapMb ?? "n/a"} MB  models ${mark.models ?? "n/a"}`);
    }
  }
}

function writeReport(report) {
  const outDir = join(stressDir, "out");
  mkdirSync(outDir, { recursive: true });
  const stamp = report.startedAt.replace(/[:.]/g, "-");
  const stamped = join(outDir, `${report.scenario}-${stamp}.json`);
  const latest = join(outDir, `latest-${report.scenario}.json`);
  const body = JSON.stringify(report, null, 2);
  writeFileSync(stamped, body);
  writeFileSync(latest, body);
  console.log(`[stress] report ${latest}`);
}

const requested = process.argv.slice(2).filter((arg) => !arg.startsWith("-"));
const scenarios = requested.length === 0 ? ["conversation", "devmode", "compact"] : requested;
for (const scenario of scenarios) {
  if (scenario !== "conversation" && scenario !== "devmode" && scenario !== "compact") {
    console.error(`Unknown scenario ${scenario}. Use conversation, devmode, or compact.`);
    process.exit(2);
  }
}

await prepareBundles();
let failed = false;
for (const scenario of scenarios) {
  console.log(`\n[stress] running ${scenario}`);
  const report = await runScenario(scenario);
  writeReport(report);
  printReport(report);
  if (report.checks.some((item) => !item.ok)) failed = true;
}
process.exit(failed ? 1 : 0);
