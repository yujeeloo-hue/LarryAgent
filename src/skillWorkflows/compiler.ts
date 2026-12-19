import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ToolDefinition } from "../tools/types.js";
import { ensureSkillWorkflowCacheDir, resolveSkillWorkflowTsc } from "./config.js";
import { generateWorkflowSdkBundle } from "./dtsGenerator.js";
import type { WorkflowCompileDiagnostic } from "./types.js";

const execFileAsync = promisify(execFile);

const TSC_TIMEOUT_MS = 20_000;

export type CompiledWorkflowArtifact = {
  ok: true;
  code: string;
  sourceHash: string;
  cached: boolean;
};

export type CompileWorkflowFailure = {
  ok: false;
  diagnostics: WorkflowCompileDiagnostic[];
  sourceHash: string;
};

export type CompileWorkflowResult =
  | CompiledWorkflowArtifact
  | CompileWorkflowFailure;

const FORBIDDEN_SOURCE_PATTERNS: Array<{ re: RegExp; code: string; message: string }> = [
  {
    re: /(?:^|[\n;])\s*import\s+(?:type\s+)?[\w*{]/,
    code: "WF001",
    message: "Static import statements are forbidden in skill workflows; use ctx.tools instead.",
  },
  {
    re: /\bimport\s*\(/,
    code: "WF002",
    message: "Dynamic import() is forbidden in skill workflows.",
  },
  {
    re: /\brequire\s*\(/,
    code: "WF003",
    message: "require() is forbidden in skill workflows; use ctx.tools instead.",
  },
  {
    re: /\beval\s*\(/,
    code: "WF004",
    message: "eval() is forbidden in skill workflows.",
  },
  {
    re: /\bnew\s+Function\s*\(/,
    code: "WF005",
    message: "new Function() is forbidden in skill workflows.",
  },
];

function stripStringAndCommentBodies(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      out += "  ";
      i += 2;
      while (i < source.length && source[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        out += source[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      if (i < source.length) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      out += " ";
      i += 1;
      while (i < source.length) {
        const c = source[i]!;
        if (c === "\\") {
          out += "  ";
          i += 2;
          continue;
        }
        if (c === quote) {
          out += " ";
          i += 1;
          break;
        }
        out += c === "\n" ? "\n" : " ";
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function lineColAt(text: string, offset: number): { line: number; col: number } {
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text[i] === "\n") {
      line += 1;
      lastNl = i;
    }
  }
  return { line, col: offset - lastNl };
}

export function checkStaticSourceGuards(source: string): WorkflowCompileDiagnostic[] {
  const masked = stripStringAndCommentBodies(source);
  const diagnostics: WorkflowCompileDiagnostic[] = [];
  for (const rule of FORBIDDEN_SOURCE_PATTERNS) {
    const match = rule.re.exec(masked);
    if (match) {
      const pos = lineColAt(source, match.index);
      diagnostics.push({
        line: pos.line,
        col: pos.col,
        code: rule.code,
        message: rule.message,
      });
    }
  }
  if (!/export\s+const\s+meta\b/.test(masked)) {
    diagnostics.push({
      line: 1,
      col: 1,
      code: "WF010",
      message: 'Workflow must export "meta" (export const meta = { id, title, description, mode, inputSchema? }).',
    });
  }
  if (!/export\s+(?:async\s+)?function\s+run\b|export\s+const\s+run\b/.test(masked)) {
    diagnostics.push({
      line: 1,
      col: 1,
      code: "WF011",
      message: 'Workflow must export an async "run(ctx)" function.',
    });
  }
  return diagnostics;
}

export function parseTscDiagnostics(output: string): WorkflowCompileDiagnostic[] {
  const out: WorkflowCompileDiagnostic[] = [];
  const lineRe = /^.*?\((\d+),(\d+)\):\s+(?:error|warning)\s+(TS\d+):\s*(.+)$/;
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = lineRe.exec(line);
    if (match) {
      out.push({
        line: Number(match[1]),
        col: Number(match[2]),
        code: match[3]!,
        message: match[4]!,
      });
    }
  }
  if (out.length === 0 && output.trim()) {
    out.push({
      line: 1,
      col: 1,
      code: "TS0000",
      message: output.trim().slice(0, 1000),
    });
  }
  return out;
}

export async function compileWorkflowSource(
  source: string,
  options?: {
    definitions?: ToolDefinition[];
    skipCache?: boolean;
  },
): Promise<CompileWorkflowResult> {
  const sdk = generateWorkflowSdkBundle(options?.definitions);
  const sourceHash = createHash("sha256")
    .update(source)
    .update("\0")
    .update(sdk.hash)
    .digest("hex");

  const guardErrors = checkStaticSourceGuards(source);
  if (guardErrors.length > 0) {
    return { ok: false, diagnostics: guardErrors, sourceHash };
  }

  const cacheRoot = await ensureSkillWorkflowCacheDir();
  const compiledDir = join(cacheRoot, "compiled");
  const cacheFile = join(compiledDir, `${sourceHash}.js`);

  if (!options?.skipCache) {
    try {
      const cachedCode = await readFile(cacheFile, "utf8");
      if (cachedCode.length > 0) {
        return { ok: true, code: cachedCode, sourceHash, cached: true };
      }
    } catch {
    }
  }

  const tscBin = resolveSkillWorkflowTsc();
  if (!tscBin) {
    return {
      ok: false,
      sourceHash,
      diagnostics: [
        {
          line: 1,
          col: 1,
          code: "WF099",
          message: "Bundled TypeScript compiler (tsc) was not found.",
        },
      ],
    };
  }

  const workDir = join(cacheRoot, "build", randomUUID());
  const outDir = join(workDir, "out");
  await mkdir(outDir, { recursive: true });

  try {
    const runtimePath = join(workDir, "runtime.d.ts");
    const toolsPath = join(workDir, "tools.d.ts");
    const entryPath = join(workDir, "workflow.ts");
    const tsconfigPath = join(workDir, "tsconfig.json");

    await Promise.all([
      writeFile(runtimePath, sdk.runtimeDts, "utf8"),
      writeFile(toolsPath, sdk.toolsDts, "utf8"),
      writeFile(entryPath, source, "utf8"),
      writeFile(
        tsconfigPath,
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              module: "CommonJS",
              lib: ["ES2022"],
              strict: true,
              noUncheckedIndexedAccess: true,
              noImplicitAny: true,
              types: [],
              outDir: "./out",
              skipLibCheck: true,
              noEmitOnError: true,
            },
            files: ["runtime.d.ts", "tools.d.ts", "workflow.ts"],
          },
          null,
          2,
        ),
        "utf8",
      ),
    ]);

    try {
      await execFileAsync(tscBin, ["-p", tsconfigPath], {
        cwd: workDir,
        timeout: TSC_TIMEOUT_MS,
        maxBuffer: 2 * 1024 * 1024,
      });
    } catch (err) {
      const stdout =
        err && typeof err === "object" && "stdout" in err
          ? String((err as { stdout?: unknown }).stdout ?? "")
          : "";
      const stderr =
        err && typeof err === "object" && "stderr" in err
          ? String((err as { stderr?: unknown }).stderr ?? "")
          : "";
      const combined = [stdout, stderr].filter(Boolean).join("\n");
      return {
        ok: false,
        sourceHash,
        diagnostics: parseTscDiagnostics(
          combined || (err instanceof Error ? err.message : "TypeScript compilation failed."),
        ),
      };
    }

    const emittedPath = join(outDir, "workflow.js");
    const code = await readFile(emittedPath, "utf8");
    await mkdir(compiledDir, { recursive: true });
    await writeFile(cacheFile, code, "utf8");
    return { ok: true, code, sourceHash, cached: false };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
