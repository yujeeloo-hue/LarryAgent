import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { chatCompletionOnce, streamChatCompletion } from "../../openaiCompatibleClient.js";
import type { OpenAiCompatibleClientConfig } from "../../types.js";
import type { StreamEvent } from "../../streamEvents.js";
import {
  HUNYUAN_RATE_LIMIT_MAX_ATTEMPTS,
  hunyuanBackoffMs,
  isHunyuanRateLimitClient,
  resetHunyuanRateLimitCooldown,
} from "./hunyuanRateLimit.js";

const originalFetch = globalThis.fetch;
const MESSAGES = [{ role: "user" as const, content: "hi" }];

const HY = {
  baseUrl: "https://tokenlink.woa.com/openapi/v1",
  apiKey: "k",
  model: "hy4-flash",
} satisfies OpenAiCompatibleClientConfig;

const OTHER = {
  baseUrl: "https://tokenlink.woa.com/openapi/v1",
  apiKey: "k",
  model: "deepseek-flash",
} satisfies OpenAiCompatibleClientConfig;

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetHunyuanRateLimitCooldown();
});

function limited(headers: Record<string, string> = {}): Response {
  return new Response(
    JSON.stringify({ error: { message: "触发限流【request_id】test" } }),
    { status: 429, headers },
  );
}

function jsonOk(text = "ok"): Response {
  return new Response(
    JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: text } }],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function sseOk(text = "ok"): Response {
  const body = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}`,
    "",
    "data: [DONE]",
    "",
  ].join("\n");
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function httpError(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: { message } }), { status });
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function settle<T>(
  t: { mock: { timers: { tick: (ms: number) => void } } },
  pending: Promise<T>,
): Promise<T> {
  const guarded = pending.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  let finished = false;
  for (let i = 0; i < 80; i += 1) {
    await flush();
    const status = await Promise.race([
      guarded.then(() => "done" as const),
      new Promise<"wait">((resolve) => setImmediate(() => resolve("wait"))),
    ]);
    if (status === "done") {
      finished = true;
      break;
    }
    t.mock.timers.tick(30_000);
  }
  if (!finished) throw new Error("retry loop did not finish");
  const result = await guarded;
  if (!result.ok) throw result.error;
  return result.value;
}

async function collect(
  config: OpenAiCompatibleClientConfig,
  maxAttempts?: number,
): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of streamChatCompletion(config, {
    messages: MESSAGES,
    timeoutMs: 0,
    ...(maxAttempts !== undefined ? { maxAttempts } : {}),
  })) {
    events.push(event);
  }
  return events;
}

describe("hunyuan rate-limit identity", () => {
  it("matches hy4, hy4-* and hunyuan model or host", () => {
    assert.equal(isHunyuanRateLimitClient({ model: "hy4" }), true);
    assert.equal(isHunyuanRateLimitClient({ model: "hy4-flash" }), true);
    assert.equal(isHunyuanRateLimitClient({ model: "HY4.preview" }), true);
    assert.equal(isHunyuanRateLimitClient({ model: "hunyuan-turbo" }), true);
    assert.equal(
      isHunyuanRateLimitClient({
        model: "alias",
        baseUrl: "https://api.hunyuan.cloud.tencent.com/v1",
      }),
      true,
    );
    assert.equal(isHunyuanRateLimitClient({ model: "hy40" }), false);
    assert.equal(
      isHunyuanRateLimitClient({
        model: "deepseek-flash",
        baseUrl: "https://tokenlink.woa.com/openapi/v1",
      }),
      false,
    );
  });

  it("doubles the wait from 2s and caps it at 30s", () => {
    assert.deepEqual(
      [1, 2, 3, 4, 5, 16].map((attempt) => hunyuanBackoffMs(attempt)),
      [2_000, 4_000, 8_000, 16_000, 30_000, 30_000],
    );
  });
});

describe("hunyuan HTTP 429 retry", () => {
  it("retries hy4-flash 16 times and then stops", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return limited();
    }) as typeof fetch;
    const events = await settle(t, collect(HY));
    assert.equal(calls, HUNYUAN_RATE_LIMIT_MAX_ATTEMPTS);
    assert.equal(events.at(-1)?.type, "done");
    assert.equal(
      events.some((event) => event.type === "error" && event.message.includes("触发限流")),
      true,
    );
  });

  it("keeps a non-hunyuan 429 on the 3-attempt policy", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return limited();
    }) as typeof fetch;
    await settle(t, collect(OTHER));
    assert.equal(calls, 3);
  });

  it("uses the 500ms backoff for a non-hunyuan 429", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return calls === 1 ? limited() : sseOk();
    }) as typeof fetch;
    const pending = collect(OTHER);
    await flush();
    assert.equal(calls, 1);
    t.mock.timers.tick(499);
    await flush();
    assert.equal(calls, 1);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(calls, 2);
    const events = await pending;
    assert.equal(events.at(-1)?.type, "done");
  });

  it("caps a non-hunyuan Retry-After at 10s", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return calls === 1 ? limited({ "retry-after": "30" }) : sseOk();
    }) as typeof fetch;
    const pending = collect(OTHER);
    await flush();
    t.mock.timers.tick(9_999);
    await flush();
    assert.equal(calls, 1);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(calls, 2);
    await pending;
  });

  it("honors Hunyuan Retry-After and caps it at 30s", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return calls === 1 ? limited({ "retry-after": "120" }) : sseOk();
    }) as typeof fetch;
    const pending = collect(HY);
    await flush();
    t.mock.timers.tick(29_999);
    await flush();
    assert.equal(calls, 1);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(calls, 2);
    await pending;
  });

  it("does not extend 502 or an explicit single attempt", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return httpError(502, "bad gateway");
    }) as typeof fetch;
    await assert.rejects(settle(t, chatCompletionOnce(HY, {
      messages: MESSAGES,
      timeoutMs: 0,
    })), /bad gateway/);
    assert.equal(calls, 3);

    calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return limited();
    }) as typeof fetch;
    const events = await collect(HY, 1);
    assert.equal(calls, 1);
    assert.equal(events.at(-1)?.type, "done");
  });

  it("waits out the cooldown before the next Hunyuan call", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return calls === 1 ? limited() : jsonOk("later");
    }) as typeof fetch;
    const first = await collect(HY, 1);
    assert.equal(first.at(-1)?.type, "done");
    assert.equal(calls, 1);
    const second = chatCompletionOnce(HY, { messages: MESSAGES, timeoutMs: 0 });
    await flush();
    assert.equal(calls, 1);
    t.mock.timers.tick(1_999);
    await flush();
    assert.equal(calls, 1);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(calls, 2);
    assert.equal((await second).content, "later");
  });

  it("retries a non-stream Hunyuan 429 past the third attempt", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return calls < 4 ? limited() : jsonOk("done");
    }) as typeof fetch;
    const result = await settle(t, chatCompletionOnce(HY, {
      messages: MESSAGES,
      timeoutMs: 0,
    }));
    assert.equal(calls, 4);
    assert.equal(result.content, "done");
  });
});
