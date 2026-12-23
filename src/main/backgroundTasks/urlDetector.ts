const ANSI_ESCAPE_RE =
  // eslint-disable-next-line no-control-regex
  /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g;

const LOCAL_URL_RE =
  /\b(https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):\d+(?:\/[^\s'"<>)\],;]*)?)/gi;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, "");
}

export function extractLocalUrls(text: string): string[] {
  const clean = stripAnsi(text);
  const found: string[] = [];
  const seen = new Set<string>();
  LOCAL_URL_RE.lastIndex = 0;
  for (const match of clean.matchAll(LOCAL_URL_RE)) {
    let raw = match[1] ?? "";
    raw = raw.replace(/[.,;:!?)'"]+$/, "");
    if (!raw) continue;
    raw = raw.replace("://0.0.0.0:", "://localhost:");
    const key = raw.toLowerCase().replace(/\/+$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(raw);
  }
  return found;
}

export function deriveTaskLabel(command: string, explicit?: string): string {
  const trimmedExplicit = explicit?.trim();
  if (trimmedExplicit) {
    return trimmedExplicit.length > 48
      ? `${trimmedExplicit.slice(0, 47)}…`
      : trimmedExplicit;
  }
  const singleLine = command.trim().split(/\r?\n/)[0]?.trim() ?? "";
  if (!singleLine) return "Background task";

  // Strip leading env assignments like PORT=3000 NODE_ENV=dev
  const withoutEnv = singleLine.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+/, "");
  const tokens = withoutEnv.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return "Background task";

  const first = tokens[0]!.replace(/^.*[/\\]/, "");
  if (
    (first === "npm" || first === "pnpm" || first === "yarn" || first === "bun") &&
    tokens[1]
  ) {
    const sub = tokens[1] === "run" && tokens[2] ? `${tokens[1]} ${tokens[2]}` : tokens[1];
    const candidate = `${first} ${sub}`;
    return candidate.length > 36 ? `${candidate.slice(0, 35)}…` : candidate;
  }
  if ((first === "python" || first === "python3") && tokens[1] === "-m" && tokens[2]) {
    return `${first} ${tokens[2]}`.slice(0, 36);
  }
  if (first === "node" && tokens[1] && !tokens[1].startsWith("-")) {
    return `node ${tokens[1].replace(/^.*[/\\]/, "")}`.slice(0, 36);
  }
  const candidate = tokens.slice(0, 2).join(" ");
  return candidate.length > 36 ? `${candidate.slice(0, 35)}…` : candidate;
}
