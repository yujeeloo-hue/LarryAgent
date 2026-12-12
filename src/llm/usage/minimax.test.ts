import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { minimaxUsageAdapter } from "./minimax.js";
import type { ProviderUsageProfile } from "./types.js";

const realFetch = globalThis.fetch;

after(() => {
  globalThis.fetch = realFetch;
});

function stubFetch(
  handler: (input: string | URL, init?: RequestInit) => Promise<Response>,
): void {
  globalThis.fetch = ((input: string | URL, init?: RequestInit) =>
    handler(input, init)) as typeof fetch;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const PROFILE: ProviderUsageProfile = {
  id: "minimax",
  name: "MiniMax-M4",
  baseUrl: "https://api.minimax.cn/v1/chat/completions",
  modelId: "MiniMax-M4",
};

const GENERAL_ENTRY = {
  start_time: 1796726721648,
  end_time: 1796744721648,
  remains_time: 17999996,
  current_interval_total_count: 0,
  current_interval_usage_count: 0,
  model_name: "general",
  current_weekly_total_count: 0,
  current_weekly_usage_count: 0,
  weekly_start_time: 1796726395689,
  weekly_end_time: 1797331195689,
  weekly_remains_time: 604474037,
  current_interval_status: 1,
  current_interval_remaining_percent: 100,
  current_weekly_status: 1,
  current_weekly_remaining_percent: 97,
};

const REMAINS_PAYLOAD = {
  model_remains: [GENERAL_ENTRY],
  base_resp: { status_code: 0, status_msg: "success" },
};

describe("minimaxUsageAdapter.matches", () => {
  it("matches the CN and international API hosts", () => {
    assert.equal(minimaxUsageAdapter.matches(PROFILE), true);
    assert.equal(
      minimaxUsageAdapter.matches({
        ...PROFILE,
        baseUrl: "https://api.minimaxi.com/v1",
      }),
      true,
    );
    assert.equal(
      minimaxUsageAdapter.matches({
        ...PROFILE,
        baseUrl: "https://api.minimax.io/v1",
      }),
      true,
    );
  });

  it("rejects other hosts and garbage", () => {
    assert.equal(
      minimaxUsageAdapter.matches({
        ...PROFILE,
        baseUrl: "https://api.deepseek.com/v1",
      }),
      false,
    );
    assert.equal(
      minimaxUsageAdapter.matches({ ...PROFILE, baseUrl: "not a url" }),
      false,
    );
  });
});

describe("minimaxUsageAdapter.query", () => {
  it("derives the quota endpoint from the base URL origin", async () => {
    const seen: string[] = [];
    stubFetch(async (input) => {
      seen.push(String(input));
      return jsonResponse(REMAINS_PAYLOAD);
    });
    await minimaxUsageAdapter.query({ ...PROFILE, apiKey: "sk-test" });
    assert.deepEqual(seen, ["https://api.minimax.cn/v1/token_plan/remains"]);
  });

  it("sends the key as a bearer token", async () => {
    let auth: string | null = null;
    stubFetch(async (_input, init) => {
      auth = new Headers(init?.headers).get("Authorization");
      return jsonResponse(REMAINS_PAYLOAD);
    });
    await minimaxUsageAdapter.query({ ...PROFILE, apiKey: "sk-test" });
    assert.equal(auth, "Bearer sk-test");
  });

  it("turns remaining percents into used bars with reset lines", async () => {
    stubFetch(async () => jsonResponse(REMAINS_PAYLOAD));
    const snapshot = await minimaxUsageAdapter.query({
      ...PROFILE,
      apiKey: "sk-test",
    });
    assert.equal(snapshot.error, undefined);
    assert.equal(snapshot.title, "MiniMax");
    assert.deepEqual(
      snapshot.bars.map((bar) => [bar.label, bar.percent]),
      [
        ["5h", 0],
        ["Weekly", 3],
      ],
    );
    assert.equal(snapshot.lines.length, 2);
    assert.match(snapshot.lines[0]!, /^5h resets /);
    assert.match(snapshot.lines[1]!, /^Weekly resets /);
  });

  it("skips the weekly bar when the plan has no weekly limit", async () => {
    stubFetch(async () =>
      jsonResponse({
        ...REMAINS_PAYLOAD,
        model_remains: [{ ...GENERAL_ENTRY, current_weekly_status: 3 }],
      }),
    );
    const snapshot = await minimaxUsageAdapter.query({
      ...PROFILE,
      apiKey: "sk-test",
    });
    assert.deepEqual(
      snapshot.bars.map((bar) => bar.label),
      ["5h"],
    );
    assert.equal(snapshot.lines.length, 1);
  });

  it("picks the general entry over other models", async () => {
    stubFetch(async () =>
      jsonResponse({
        ...REMAINS_PAYLOAD,
        model_remains: [
          {
            ...GENERAL_ENTRY,
            model_name: "video",
            current_interval_remaining_percent: 10,
          },
          GENERAL_ENTRY,
        ],
      }),
    );
    const snapshot = await minimaxUsageAdapter.query({
      ...PROFILE,
      apiKey: "sk-test",
    });
    assert.equal(snapshot.bars[0]!.percent, 0);
  });

  it("falls back to the coding plan path when token plan is unavailable", async () => {
    const seen: string[] = [];
    stubFetch(async (input) => {
      const url = String(input);
      seen.push(url);
      return url.endsWith("/v1/token_plan/remains")
        ? new Response("404 page not found", { status: 404 })
        : jsonResponse(REMAINS_PAYLOAD);
    });
    const snapshot = await minimaxUsageAdapter.query({
      ...PROFILE,
      apiKey: "sk-test",
    });
    assert.deepEqual(seen, [
      "https://api.minimax.cn/v1/token_plan/remains",
      "https://api.minimax.cn/v1/api/openplatform/coding_plan/remains",
    ]);
    assert.equal(snapshot.error, undefined);
  });

  it("reports an invalid key from the base_resp envelope", async () => {
    stubFetch(async () =>
      jsonResponse({
        base_resp: { status_code: 1004, status_msg: "login fail" },
      }),
    );
    const snapshot = await minimaxUsageAdapter.query({
      ...PROFILE,
      apiKey: "sk-test",
    });
    assert.equal(snapshot.error, "Invalid API key");
  });

  it("reports other business errors with their code", async () => {
    stubFetch(async () =>
      jsonResponse({ base_resp: { status_code: 2013, status_msg: "boom" } }),
    );
    const snapshot = await minimaxUsageAdapter.query({
      ...PROFILE,
      apiKey: "sk-test",
    });
    assert.equal(snapshot.error, "Request failed (code 2013)");
  });

  it("reports missing quota when no model remains are returned", async () => {
    stubFetch(async () =>
      jsonResponse({
        model_remains: [],
        base_resp: { status_code: 0, status_msg: "success" },
      }),
    );
    const snapshot = await minimaxUsageAdapter.query({
      ...PROFILE,
      apiKey: "sk-test",
    });
    assert.equal(snapshot.error, "No coding plan quota");
  });

  it("reports HTTP failures", async () => {
    stubFetch(async () => new Response("nope", { status: 500 }));
    const snapshot = await minimaxUsageAdapter.query({
      ...PROFILE,
      apiKey: "sk-test",
    });
    assert.equal(snapshot.error, "Request failed (HTTP 500)");
  });

  it("requires a key", async () => {
    let called = false;
    stubFetch(async () => {
      called = true;
      return jsonResponse(REMAINS_PAYLOAD);
    });
    const snapshot = await minimaxUsageAdapter.query({
      ...PROFILE,
      apiKey: "   ",
    });
    assert.equal(called, false);
    assert.equal(snapshot.error, "Not configured");
  });
});
