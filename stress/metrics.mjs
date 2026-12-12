import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));

const ROLES = ["main", "renderer", "gpu", "utility", "other"];

export function quantile(values, q) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1));
  return sorted[index];
}

export function frameStats(deltas) {
  const clean = deltas.filter((value) => value > 0 && value < 30_000);
  if (clean.length === 0) {
    return { fps: null, p95Ms: null, worstFps: null, maxFrameMs: null, longFrames: 0, count: 0 };
  }
  const mean = clean.reduce((sum, value) => sum + value, 0) / clean.length;
  const p95 = quantile(clean, 0.95);
  const maxFrame = Math.max(...clean);
  return {
    fps: round(1000 / mean),
    p95Ms: round(p95),
    worstFps: p95 > 0 ? round(1000 / p95) : null,
    maxFrameMs: round(maxFrame),
    longFrames: clean.filter((value) => value > 50).length,
    count: clean.length,
  };
}

export function round(value) {
  if (value == null || !Number.isFinite(value)) return null;
  return Math.round(value * 10) / 10;
}

function emptyCpu() {
  return { total: 0, main: 0, renderer: 0, gpu: 0, utility: 0, other: 0 };
}

function emptyMemory() {
  return {
    privateTotal: 0,
    privateMain: 0,
    privateRenderer: 0,
    privateGpu: 0,
    privateUtility: 0,
    privateOther: 0,
  };
}

function roleOf(proc, rootPid) {
  if (proc.pid === rootPid) return "main";
  const command = `${proc.command || ""} ${proc.name || ""}`;
  if (command.includes("--type=renderer")) return "renderer";
  if (command.includes("--type=gpu")) return "gpu";
  if (command.includes("--type=utility")) return "utility";
  return "other";
}

function asList(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") return [value];
  return [];
}

function memoryKey(role) {
  return `private${role[0].toUpperCase()}${role.slice(1)}`;
}

export class OsSampler {
  constructor(rootPid) {
    this.rootPid = rootPid;
    this.memoryKind = process.platform === "win32" ? "private" : "rss";
    this.cpuIsRate = process.platform !== "win32";
    this.latestProcs = [];
    this.latestCpu = null;
    this.latestSnapshotAt = 0;
    this.previous = new Map();
    this.buffer = "";
    this.child = null;
    this.timer = null;
    if (process.platform === "win32") this.startWindows();
    else this.startPoll();
  }

  startWindows() {
    this.child = spawn("powershell.exe", [
      "-NoProfile",
      "-ExecutionPolicy", "Bypass",
      "-File", join(dir, "sampler.ps1"),
      "-RootPid", String(this.rootPid),
    ], { windowsHide: true });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this.push(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk) => {
      const text = String(chunk).trim();
      if (text) console.error(`[sampler] ${text}`);
    });
  }

  startPoll() {
    const tick = () => {
      this.pollUnix().catch((err) => console.error("[sampler]", err));
    };
    tick();
    this.timer = setInterval(tick, 400);
  }

  ingest(procs, at) {
    this.latestProcs = procs;
    const cpu = emptyCpu();
    const seen = new Set();
    let computed = this.cpuIsRate;
    for (const proc of procs) {
      const role = roleOf(proc, this.rootPid);
      seen.add(proc.pid);
      if (this.cpuIsRate) {
        const percent = Number.isFinite(proc.cpu) ? proc.cpu : 0;
        cpu[role] += percent;
        cpu.total += percent;
        continue;
      }
      const prev = this.previous.get(proc.pid);
      if (prev && at > prev.at) {
        const elapsedSec = (at - prev.at) / 1000;
        const delta = proc.cpu - prev.cpu;
        if (delta >= 0 && elapsedSec > 0.05) {
          const percent = (delta / elapsedSec) * 100;
          if (percent >= 0 && percent < 10_000) {
            cpu[role] += percent;
            cpu.total += percent;
            computed = true;
          }
        }
      }
      this.previous.set(proc.pid, { cpu: proc.cpu, at });
    }
    for (const pid of this.previous.keys()) {
      if (!seen.has(pid)) this.previous.delete(pid);
    }
    if (computed) {
      for (const role of ROLES) cpu[role] = round(cpu[role]);
      cpu.total = round(cpu.total);
      this.latestCpu = cpu;
      this.latestSnapshotAt = at;
    }
  }

  push(chunk) {
    this.buffer += chunk;
    const lines = this.buffer.split(/\r?\n/);
    this.buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith("SAMPLER_ERROR")) {
        console.error(`[sampler] ${trimmed}`);
        continue;
      }
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && "procs" in parsed) {
          const at = typeof parsed.at === "number" && Number.isFinite(parsed.at) ? parsed.at : Date.now();
          this.ingest(asList(parsed.procs).map(normalizeProc), at);
        } else {
          this.ingest(asList(parsed).map(normalizeProc), Date.now());
        }
      } catch {
        console.error(`[sampler] bad line ${trimmed.slice(0, 180)}`);
      }
    }
  }

  async pollUnix() {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const exec = promisify(execFile);
    const at = Date.now();
    const { stdout } = await exec("ps", ["-ax", "-o", "pid=,ppid=,rss=,%cpu=,command="], { maxBuffer: 8_000_000 });
    const rows = [];
    for (const line of stdout.split("\n")) {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/);
      if (!match) continue;
      rows.push({
        pid: Number(match[1]),
        ppid: Number(match[2]),
        name: "",
        command: match[5] || "",
        cpu: Number(match[4]),
        private: Number(match[3]) * 1024,
        workingSet: Number(match[3]) * 1024,
      });
    }
    const children = new Map();
    for (const row of rows) {
      const list = children.get(row.ppid) ?? [];
      list.push(row.pid);
      children.set(row.ppid, list);
    }
    const keep = new Set([this.rootPid]);
    const queue = [this.rootPid];
    while (queue.length > 0) {
      const current = queue.pop();
      for (const child of children.get(current) ?? []) {
        if (keep.has(child)) continue;
        keep.add(child);
        queue.push(child);
      }
    }
    this.ingest(rows.filter((row) => keep.has(row.pid)), at);
  }

  memoryMb() {
    if (this.latestProcs.length === 0) return null;
    const bytes = emptyMemory();
    for (const proc of this.latestProcs) {
      const role = roleOf(proc, this.rootPid);
      bytes.privateTotal += proc.private;
      bytes[memoryKey(role)] += proc.private;
    }
    const memoryMb = {};
    for (const [key, value] of Object.entries(bytes)) {
      memoryMb[key] = round(value / (1024 * 1024));
    }
    return memoryMb;
  }

  sample() {
    return {
      cpu: this.latestCpu ? { ...this.latestCpu } : null,
      memoryMb: this.memoryMb(),
      snapshotAt: this.latestSnapshotAt,
    };
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.child && !this.child.killed) this.child.kill();
  }
}

function normalizeProc(raw) {
  return {
    pid: Number(raw.pid),
    ppid: Number(raw.ppid),
    name: String(raw.name || ""),
    command: String(raw.command || ""),
    cpu: Number(raw.cpu) || 0,
    private: Number(raw.private) || 0,
    workingSet: Number(raw.workingSet) || 0,
  };
}
