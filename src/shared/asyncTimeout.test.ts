import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sleepAbortable, waitWithTimeout } from "./asyncTimeout.js";

describe("asyncTimeout", () => {
  it("waitWithTimeout resolves with value before timeout", async () => {
    const result = await waitWithTimeout(Promise.resolve(42), 5_000);
    assert.deepEqual(result, { timedOut: false, value: 42 });
  });

  it("waitWithTimeout times out when promise does not settle in time", async () => {
    const never = new Promise<number>(() => {});
    const result = await waitWithTimeout(never, 15, { unref: false });
    assert.deepEqual(result, { timedOut: true });
  });

  it("sleepAbortable returns false immediately when signal aborts", async () => {
    const ac = new AbortController();
    const start = Date.now();
    const t = setTimeout(() => ac.abort(), 15);
    try {
      const completed = await sleepAbortable(5_000, ac.signal, { unref: false });
      assert.equal(completed, false);
      assert.ok(Date.now() - start < 1_000);
    } finally {
      clearTimeout(t);
    }
  });
});
