import { connectCdp } from "./cdp.mjs";
import { round } from "./metrics.mjs";

function workerLabel(target) {
  const url = String(target.url || target.title || "worker");
  const file = url.split(/[/\\]/).pop() || url;
  return file.split("?")[0] || file;
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`timeout ${label}`)), ms)),
  ]);
}

export async function measureWorkers(port) {
  let targets = [];
  try {
    const response = await withTimeout(fetch(`http://127.0.0.1:${port}/json/list`), 2_000, "json/list");
    const pages = await response.json();
    targets = pages.filter((entry) => entry.type === "worker" || entry.type === "shared_worker");
  } catch {
    return [];
  }
  const heaps = [];
  for (const target of targets) {
    if (!target.webSocketDebuggerUrl) continue;
    const cdp = connectCdp(target.webSocketDebuggerUrl);
    const title = workerLabel(target);
    try {
      await withTimeout(cdp.ready, 2_000, `${title}:open`);
      await withTimeout(cdp.send("Runtime.enable"), 2_000, `${title}:Runtime.enable`);
      try {
        await withTimeout(cdp.send("HeapProfiler.enable"), 2_000, `${title}:HeapProfiler.enable`);
        await withTimeout(cdp.send("HeapProfiler.collectGarbage"), 3_000, `${title}:gc`);
      } catch {}
      const usage = await withTimeout(cdp.send("Runtime.getHeapUsage"), 2_000, `${title}:getHeapUsage`);
      const used = typeof usage.usedSize === "number" ? usage.usedSize : null;
      heaps.push({ title, heapMb: used != null ? round(used / (1024 * 1024)) : null });
    } catch (err) {
      heaps.push({
        title,
        heapMb: null,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      cdp.close();
    }
  }
  return heaps;
}
