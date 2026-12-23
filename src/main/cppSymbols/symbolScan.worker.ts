import { parentPort } from "node:worker_threads";
import { openCppSymbolDatabase, type CppSymbolDatabase } from "./db.js";
import { removeCppFileSymbols } from "./db.js";
import { normalizeSymbolPath } from "./paths.js";
import { reindexCppFile, scanCppSymbolDatabase } from "./scanWorkspace.js";

type Inbound =
  | { type: "start"; root: string; dbPath: string; extraRoots?: string[]; paused?: boolean }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "upsert"; path: string }
  | { type: "remove"; path: string }
  | { type: "stop" };

if (!parentPort) {
  throw new Error("C++ symbol worker requires parentPort");
}

const port = parentPort;
let stopped = false;
let paused = false;
let started = false;
let db: CppSymbolDatabase | null = null;
const dirty = new Map<string, "upsert" | "remove">();
let wake: (() => void) | null = null;
const resumeWaiters: Array<() => void> = [];

function poke(): void {
  const resume = wake;
  wake = null;
  resume?.();
}

function releaseResumeWaiters(): void {
  const waiters = resumeWaiters.splice(0);
  for (const resolve of waiters) resolve();
}

function setPaused(value: boolean): void {
  paused = value;
  if (!paused) releaseResumeWaiters();
}

/** Parks the scanner while a build owns the CPU; a stop releases it too. */
async function waitForResume(): Promise<void> {
  while (paused && !stopped) {
    await new Promise<void>((resolve) => resumeWaiters.push(resolve));
  }
}

port.on("message", (msg: Inbound) => {
  if (msg.type === "stop") {
    stopped = true;
    setPaused(false);
    poke();
    return;
  }
  if (msg.type === "pause") {
    setPaused(true);
    return;
  }
  if (msg.type === "resume") {
    setPaused(false);
    return;
  }
  if (msg.type === "start") {
    if (!started) {
      started = true;
      setPaused(msg.paused === true);
      void run(msg.root, msg.dbPath, msg.extraRoots ?? []);
    }
    return;
  }
  const path = normalizeSymbolPath(msg.path);
  dirty.set(path, msg.type === "remove" ? "remove" : "upsert");
  poke();
});

async function drain(): Promise<void> {
  if (!db || dirty.size === 0) return;
  while (dirty.size > 0) {
    if (stopped) return;
    if (paused) {
      // The build churned the filesystem, not us: keep the queue and wait.
      await waitForResume();
      continue;
    }
    const next = dirty.entries().next();
    if (next.done) return;
    const [path, op] = next.value;
    dirty.delete(path);
    if (op === "remove") removeCppFileSymbols(db, path);
    else await reindexCppFile(db, path);
  }
}

function waitForWork(): Promise<void> {
  if (stopped || dirty.size > 0) return Promise.resolve();
  return new Promise((resolve) => {
    wake = resolve;
  });
}

async function run(
  root: string,
  dbPath: string,
  extraRoots: string[],
): Promise<void> {
  try {
    await waitForResume();
    if (stopped) return;
    db = openCppSymbolDatabase(dbPath);
    await scanCppSymbolDatabase({
      db,
      root,
      extraRoots,
      shouldStop: () => stopped,
      onTick: async () => {
        await drain();
        await waitForResume();
      },
      onProgress: (progress) => {
        port.postMessage({ type: "progress", ...progress });
      },
    });
    await drain();
    if (!stopped) {
      port.postMessage({ type: "idle" });
    }
    while (!stopped) {
      await waitForWork();
      if (stopped) break;
      await drain();
    }
  } catch (err) {
    port.postMessage({
      type: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  } finally {
    try {
      db?.close();
    } catch {
    }
    db = null;
  }
}
