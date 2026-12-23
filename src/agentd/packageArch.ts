import { closeSync, openSync, readSync } from "node:fs";

export type AgentdPackageArch = "linux-arm64" | "linux-x64";

const EM_X86_64 = 62;
const EM_AARCH64 = 183;

export function agentdPackageArch(cpuArch: string): AgentdPackageArch | null {
  if (cpuArch === "arm64") return "linux-arm64";
  if (cpuArch === "x64") return "linux-x64";
  return null;
}

export function packageArchInName(name: string): AgentdPackageArch | null {
  if (name.includes("linux-arm64")) return "linux-arm64";
  if (name.includes("linux-x64")) return "linux-x64";
  return null;
}

interface AgentdManifestFile {
  version?: unknown;
  file?: unknown;
  sha256?: unknown;
  arch?: unknown;
}

export interface AgentdManifest {
  agentd?: AgentdManifestFile & {
    builds?: Record<string, AgentdManifestFile>;
  };
}

export function selectAgentdManifestFile(
  manifest: AgentdManifest,
  cpuArch: string,
): { version: string; file: string; sha256?: string } | null {
  const want = agentdPackageArch(cpuArch);
  const entry = manifest.agentd;
  if (!want || !entry) return null;
  const builds = entry.builds;
  if (builds && typeof builds === "object" && !Array.isArray(builds)) {
    const hit = builds[want];
    if (!hit || typeof hit !== "object") return null;
    return normalizeRelease(entry.version, hit, want);
  }
  return normalizeRelease(entry.version, entry, want);
}

function declaredArch(file: unknown, arch: unknown): AgentdPackageArch | "conflict" | null {
  const fromName = typeof file === "string" ? packageArchInName(file) : null;
  const fromField = arch === "linux-arm64" || arch === "linux-x64" ? arch : null;
  if (fromName && fromField && fromName !== fromField) return "conflict";
  return fromName ?? fromField;
}

function normalizeRelease(
  parentVersion: unknown,
  source: AgentdManifestFile,
  want: AgentdPackageArch,
): { version: string; file: string; sha256?: string } | null {
  if (declaredArch(source.file, source.arch) !== want) return null;
  const version =
    typeof source.version === "string" && source.version.trim() ? source.version : parentVersion;
  if (typeof version !== "string" || !version.trim()) return null;
  if (typeof source.file !== "string" || !source.file.trim()) return null;
  const sha256 = typeof source.sha256 === "string" ? source.sha256 : undefined;
  return { version, file: source.file, ...(sha256 ? { sha256 } : {}) };
}

export function elfArchMismatch(nodeBin: string, cpuArch: string): string | null {
  const host = cpuArch === "x64" ? EM_X86_64 : cpuArch === "arm64" ? EM_AARCH64 : null;
  if (host === null) return null;
  let fd: number | null = null;
  try {
    fd = openSync(nodeBin, "r");
    const header = Buffer.alloc(20);
    const n = readSync(fd, header, 0, 20, 0);
    if (n < 20) return null;
    if (header[0] !== 0x7f || header.toString("ascii", 1, 4) !== "ELF") return null;
    if (header[4] !== 2 || header[5] !== 1) return null;
    const machine = header.readUInt16LE(18);
    if (machine === host) return null;
    const packaged =
      machine === EM_AARCH64 ? "linux-arm64" : machine === EM_X86_64 ? "linux-x64" : `elf-machine-${machine}`;
    const expected = agentdPackageArch(cpuArch) ?? cpuArch;
    return `refusing ${packaged} package on ${expected} host`;
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}
