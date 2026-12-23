import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  askVcsCredentials,
  buildSvnAuthArgs,
  isVcsAuthFailure,
} from "../vcs/vcsAuth.js";

const execFileAsync = promisify(execFile);

export type SvnExecResult = {
  stdout: string;
  stderr: string;
};

export class SvnCommandError extends Error {
  readonly stderr: string;
  readonly code: number | null;

  constructor(message: string, opts: { stderr?: string; code?: number | null }) {
    super(message);
    this.name = "SvnCommandError";
    this.stderr = opts.stderr ?? "";
    this.code = opts.code ?? null;
  }
}

export async function execSvn(
  cwd: string,
  args: string[],
  options?: { maxBuffer?: number; timeoutMs?: number },
): Promise<SvnExecResult> {
  const maxBuffer = options?.maxBuffer ?? 16 * 1024 * 1024;

  try {
    const { stdout, stderr } = await execFileAsync(
      "svn",
      ["--non-interactive", ...args],
      {
        cwd,
        encoding: "utf8",
        maxBuffer,
        ...(options?.timeoutMs ? { timeout: options.timeoutMs } : {}),
        ...(process.platform === "win32" ? { windowsHide: true } : {}),
      },
    );
    return {
      stdout: typeof stdout === "string" ? stdout : String(stdout),
      stderr: typeof stderr === "string" ? stderr : String(stderr),
    };
  } catch (err) {
    const e = err as {
      message?: string;
      stderr?: string;
      stdout?: string;
      code?: number | string | null;
      killed?: boolean;
    };
    const stderr =
      typeof e.stderr === "string"
        ? e.stderr
        : typeof e.message === "string"
          ? e.message
          : String(err);
    const code =
      typeof e.code === "number"
        ? e.code
        : typeof e.code === "string" && /^\d+$/.test(e.code)
          ? Number(e.code)
          : null;
    const detail = e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
      ? "svn output exceeded maxBuffer"
      : stderr.trim() || (e.killed ? "svn command timed out" : "svn command failed");
    throw new SvnCommandError(detail, { stderr, code });
  }
}


export async function execSvnWithAuth(
  cwd: string,
  args: string[],
  opts?: {
    maxBuffer?: number;
    timeoutMs?: number;
    operation?: string;
    cacheKey?: string;
    defaultUsername?: string;
  },
): Promise<SvnExecResult> {
  const execOptions = {
    maxBuffer: opts?.maxBuffer ?? 16 * 1024 * 1024,
    ...(opts?.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
  };
  let lastAuthError: SvnCommandError | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if (!lastAuthError) {
        return await execSvn(cwd, args, execOptions);
      }
      const credentials = await askVcsCredentials({
        vcs: "svn",
        operation: opts?.operation ?? "SVN",
        context: cwd,
        detail: lastAuthError.message,
        ...(opts?.defaultUsername !== undefined
          ? { defaultUsername: opts.defaultUsername }
          : {}),
        ...(opts?.cacheKey !== undefined ? { cacheKey: opts.cacheKey } : {}),
      });
      if (!credentials) {
        throw lastAuthError;
      }
      return await execSvn(
        cwd,
        [...args, ...buildSvnAuthArgs(credentials)],
        execOptions,
      );
    } catch (err) {
      if (err instanceof SvnCommandError && isVcsAuthFailure(err.message)) {
        lastAuthError = err;
        continue;
      }
      throw err;
    }
  }
  throw lastAuthError ?? new SvnCommandError("svn command failed", {
    stderr: "",
    code: null,
  });
}
