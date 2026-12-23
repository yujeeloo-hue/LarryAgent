import { parseHookJsonOutput } from "./parseOutput.js";
import type { HookHttpHandler, HookJsonOutput, HookPayload } from "./types.js";

const DEFAULT_HTTP_TIMEOUT_SEC = 30;

export type HttpHookOutcome =
  | { kind: "ok"; output: HookJsonOutput; httpStatus: number }
  | { kind: "error"; message: string; httpStatus?: number; timedOut?: boolean };

export function interpolateHttpHeaderValue(
  template: string,
  allowedEnvVars: readonly string[] | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const allowed = new Set(allowedEnvVars ?? []);
  return template.replace(
    /\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})/g,
    (_match, bare: string | undefined, braced: string | undefined) => {
      const name = bare ?? braced ?? "";
      if (!allowed.has(name)) return "";
      const val = env[name];
      return typeof val === "string" ? val : "";
    },
  );
}

export async function runHttpHook(input: {
  handler: HookHttpHandler;
  payload: HookPayload;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<HttpHookOutcome> {
  const timeoutSec =
    typeof input.handler.timeout === "number" && input.handler.timeout > 0
      ? input.handler.timeout
      : DEFAULT_HTTP_TIMEOUT_SEC;
  const timeoutMs = timeoutSec * 1000;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(input.handler.url);
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return {
        kind: "error",
        message: `Unsupported HTTP hook protocol: ${parsedUrl.protocol}`,
      };
    }
  } catch {
    return { kind: "error", message: `Invalid HTTP hook URL: ${input.handler.url}` };
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (input.handler.headers) {
    for (const [key, rawValue] of Object.entries(input.handler.headers)) {
      const name = key.trim();
      if (!name) continue;
      headers[name] = interpolateHttpHeaderValue(
        rawValue,
        input.handler.allowedEnvVars,
        input.env ?? process.env,
      );
    }
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onAbort = () => controller.abort();
  if (input.signal) {
    if (input.signal.aborted) {
      clearTimeout(timer);
      return { kind: "error", message: "HTTP hook aborted" };
    }
    input.signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    const doFetch = input.fetchImpl ?? fetch;
    const response = await doFetch(parsedUrl.toString(), {
      method: "POST",
      headers,
      body: JSON.stringify(input.payload),
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).trim().slice(0, 300);
      return {
        kind: "error",
        httpStatus: response.status,
        message: detail
          ? `HTTP hook returned ${response.status}: ${detail}`
          : `HTTP hook returned status ${response.status}`,
      };
    }

    const body = (await response.text()).trim();
    if (!body) {
      return { kind: "ok", output: {}, httpStatus: response.status };
    }

    try {
      const parsed: unknown = JSON.parse(body);
      return {
        kind: "ok",
        output: parseHookJsonOutput(parsed),
        httpStatus: response.status,
      };
    } catch {
      return {
        kind: "error",
        httpStatus: response.status,
        message: "HTTP hook returned invalid JSON",
      };
    }
  } catch (err) {
    if (timedOut) {
      return {
        kind: "error",
        message: `HTTP hook timed out after ${timeoutSec}s`,
        timedOut: true,
      };
    }
    return {
      kind: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onAbort);
  }
}
