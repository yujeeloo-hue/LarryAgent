import { isAbsolute, normalize, relative, resolve, sep } from "node:path";

/**
 * Strip single-line (`//`) and multi-line (`/* ... *\/`) comments plus trailing
 * commas outside JSON strings so JSONC plugin manifests parse safely without
 * adding external parser dependencies.
 */
export function stripJsoncCommentsAndTrailingCommas(input: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;
    const next = input[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < input.length && input[i] !== "\n" && input[i] !== "\r") {
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) {
        if (input[i] === "\n") out += "\n";
        i += 1;
      }
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  // Remove trailing commas before `}` or `]` outside strings.
  let cleaned = "";
  inString = false;
  escaped = false;
  for (let j = 0; j < out.length; j += 1) {
    const ch = out[j]!;
    if (inString) {
      cleaned += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let k = j + 1;
      while (k < out.length && /\s/.test(out[k]!)) k += 1;
      const ahead = out[k];
      if (ahead === "}" || ahead === "]") {
        continue;
      }
    }
    cleaned += ch;
  }

  return cleaned;
}

export function parseJsonc(raw: string): unknown {
  const stripped = stripJsoncCommentsAndTrailingCommas(raw);
  return JSON.parse(stripped) as unknown;
}

const VALID_DIR_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function isValidPluginDir(value: string): boolean {
  return VALID_DIR_RE.test(value);
}

export function normalizePluginDir(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (!cleaned || !/^[a-z0-9]/.test(cleaned)) {
    return `plugin-${cleaned || "pkg"}`.slice(0, 64);
  }
  return cleaned;
}

export function resolveSafeSubpath(rootDir: string, relPath: string): string | null {
  const trimmed = relPath.trim();
  if (!trimmed || trimmed.includes("\0") || isAbsolute(trimmed)) return null;
  const resolvedRoot = resolve(rootDir);
  const candidate = resolve(resolvedRoot, normalize(trimmed));
  const rel = relative(resolvedRoot, candidate);
  if (!rel || rel === "." || rel.startsWith("..") || isAbsolute(rel)) {
    return null;
  }
  const rootPrefix = resolvedRoot.endsWith(sep) ? resolvedRoot : resolvedRoot + sep;
  if (!candidate.startsWith(rootPrefix)) return null;
  return candidate;
}
