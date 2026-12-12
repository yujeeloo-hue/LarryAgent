const { app, BrowserWindow, ipcMain, protocol } = require("electron");
const { readFile, writeFile, stat, readdir } = require("fs/promises");
const { monitorEventLoopDelay } = require("perf_hooks");
const path = require("path");

protocol.registerSchemesAsPrivileged([
  {
    scheme: "jellybot-file",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");

const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();

const scenario = process.env.STRESS_SCENARIO || "conversation";
const workspace = process.env.STRESS_WORKSPACE || "";
const turns = Number(process.env.STRESS_TURNS || 480);
const cycles = Number(process.env.STRESS_CYCLES || 12);
const fileRepeats = Number(process.env.STRESS_FILE_REPEATS || 4);
const compactPasses = Number(process.env.STRESS_COMPACT_PASSES || 50);
const { compactSession, compactSoak } = require(path.join(__dirname, "dist-main", "compact.cjs"));

function emit(payload) {
  process.stdout.write(`STRESS_EVENT ${JSON.stringify(payload)}\n`);
}

function insideWorkspace(root, target) {
  if (!root) return false;
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(target);
  const relative = path.relative(resolvedRoot, resolved);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function listFiles(root) {
  if (!root) return [];
  const rootEntries = await readdir(root, { withFileTypes: true });
  const top = [];
  const nested = [];
  for (const entry of rootEntries) {
    const full = path.join(root, entry.name);
    if (entry.isFile()) {
      top.push(full);
    } else if (entry.isDirectory()) {
      const subEntries = await readdir(full, { withFileTypes: true });
      for (const sub of subEntries) {
        if (sub.isFile()) nested.push(path.join(full, sub.name));
      }
    }
  }
  top.sort();
  nested.sort();
  return [...top, ...nested];
}

function readMainMetrics() {
  const toMs = (ns) => Math.round((ns / 1e6) * 10) / 10;
  const mem = process.memoryUsage();
  return {
    eventLoopP50Ms: toMs(loopDelay.percentile(50)),
    eventLoopP95Ms: toMs(loopDelay.percentile(95)),
    eventLoopP99Ms: toMs(loopDelay.percentile(99)),
    eventLoopMaxMs: toMs(loopDelay.max),
    mainHeapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
    mainRssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
  };
}

ipcMain.handle("stress:config", async () => ({
  scenario,
  turns: Number.isFinite(turns) && turns > 0 ? turns : 480,
  cycles: Number.isFinite(cycles) && cycles > 0 ? cycles : 12,
  fileRepeats: Number.isFinite(fileRepeats) && fileRepeats > 0 ? fileRepeats : 4,
  compactPasses: Number.isFinite(compactPasses) && compactPasses > 0 ? compactPasses : 50,
  workspace,
  files: await listFiles(workspace),
}));

ipcMain.handle("stress:main-metrics", async (_event, reset) => {
  const snapshot = readMainMetrics();
  if (reset) loopDelay.reset();
  return snapshot;
});

ipcMain.handle("stress:compact", async (_event, messages) => compactSession(messages));

ipcMain.handle("stress:compact-soak", async (_event, passes) => {
  loopDelay.reset();
  const result = await compactSoak(Number(passes) || 50);
  return { ...result, mainMetrics: readMainMetrics() };
});

ipcMain.handle("stress:read-file", async (_event, targetPath) => {
  if (typeof targetPath !== "string" || !insideWorkspace(workspace, targetPath)) {
    return { ok: false, message: "path is outside the stress workspace" };
  }
  try {
    const [buffer, info] = await Promise.all([readFile(targetPath), stat(targetPath)]);
    if (buffer.includes(0)) return { ok: false, message: "binary file" };
    return {
      ok: true,
      content: buffer.toString("utf8"),
      encoding: "utf8",
      sizeBytes: info.size,
      mtimeMs: info.mtimeMs,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle("stress:write-file", async (_event, targetPath, content, hadBom) => {
  if (typeof targetPath !== "string" || !insideWorkspace(workspace, targetPath)) {
    return { ok: false, message: "path is outside the stress workspace" };
  }
  try {
    const text = typeof content === "string" ? content : "";
    const payload = hadBom ? `\uFEFF${text}` : text;
    await writeFile(targetPath, payload, "utf8");
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle("stress:vcs-base", async (_event, _root, targetPath) => {
  if (typeof targetPath !== "string" || !insideWorkspace(workspace, targetPath)) {
    return { ok: false, message: "path is outside the stress workspace" };
  }
  try {
    const current = await readFile(targetPath, "utf8");
    const lines = current.split("\n");
    if (lines.length > 2) {
      lines[0] = `${lines[0]} `;
      lines.splice(1, 0, "baseline_marker = 0");
    }
    return { ok: true, content: lines.join("\n") };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle("stress:vcs-diff", async (_event, _root, targetPath) => {
  if (typeof targetPath !== "string" || !insideWorkspace(workspace, targetPath)) {
    return { ok: false, message: "path is outside the stress workspace" };
  }
  return {
    ok: true,
    kind: "git",
    added: [1],
    modified: [2],
    deleted: [],
  };
});

ipcMain.handle("stress:finish", async (_event, stats) => {
  const payload = stats && typeof stats === "object"
    ? { ...stats, mainMetrics: stats.mainMetrics ?? readMainMetrics() }
    : stats;
  emit({ type: "done", stats: payload });
  setTimeout(() => app.exit(0), 250);
  return { ok: true };
});

ipcMain.on("stress:fail", (_event, message) => {
  emit({ type: "fail", message: String(message) });
  setTimeout(() => app.exit(1), 250);
});

app.whenReady().then(async () => {
  protocol.handle("jellybot-file", (request) => {
    const url = new URL(request.url);
    const target = url.searchParams.get("path") || "";
    if (target.endsWith(".png") || target.endsWith(".jpg") || target.endsWith(".webp")) {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>';
      return new Response(svg, { status: 200, headers: { "content-type": "image/svg+xml" } });
    }
    return new Response("<!doctype html><html><body></body></html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  });
  const page = scenario === "devmode" ? "devmode.html" : scenario === "compact" ? "compact.html" : "conversation.html";
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    show: true,
    title: scenario === "devmode" ? "Dev Mode stress" : scenario === "compact" ? "Compaction stress" : "Conversation stress",
    backgroundColor: "#141414",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, targetUrl) => {
    if (!targetUrl.startsWith("file://")) event.preventDefault();
  });
  win.webContents.on("console-message", (event) => {
    const text = typeof event?.message === "string" ? event.message : "";
    if (!text || /ResizeObserver loop/.test(text)) return;
    process.stdout.write(`PAGE ${text}\n`);
  });
  win.webContents.on("did-fail-load", (_event, code, description) => {
    emit({ type: "fail", message: `page failed to load (${code}): ${description}` });
    setTimeout(() => app.exit(1), 250);
  });
  win.once("ready-to-show", () => win.focus());
  await win.loadFile(path.join(__dirname, "dist", page));
}).catch((err) => {
  emit({ type: "fail", message: err instanceof Error ? err.message : String(err) });
  app.exit(1);
});
