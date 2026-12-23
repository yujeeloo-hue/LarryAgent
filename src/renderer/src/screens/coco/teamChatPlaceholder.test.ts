import assert from "node:assert/strict";
import test from "node:test";
import { pickPlaceholder } from "../../ui/fitPlaceholder.js";
import { teamChatPlaceholderTiers } from "./teamChatPlaceholder.js";

const measure = (text: string): number => text.length * 6;
const tierAt = (running: boolean, hasPeers: boolean, available: number): string =>
  pickPlaceholder(teamChatPlaceholderTiers(running, hasPeers), { measure, available });
const justFits = (text: string): number => measure(text) + 2;
const onePixelShort = (text: string): number => measure(text) + 1;

test("team chat hints are ordered from longest to shortest", () => {
  assert.deepEqual(teamChatPlaceholderTiers(false, false), [
    "Message CoCo or @mention a teammate…",
    "Message CoCo or @mention…",
    "Message CoCo…",
  ]);
  assert.deepEqual(teamChatPlaceholderTiers(false, true), [
    "Message CoCo or @mention a teammate or device…",
    "Message CoCo or @mention a teammate…",
    "Message CoCo or @mention…",
    "Message CoCo…",
  ]);
  assert.deepEqual(teamChatPlaceholderTiers(true, false), [
    "Queue a message for CoCo or @mention a teammate…",
    "Queue for CoCo or @mention…",
    "Queue for CoCo…",
  ]);
  assert.deepEqual(teamChatPlaceholderTiers(true, true), [
    "Queue a message for CoCo or @mention a teammate or device…",
    "Queue a message for CoCo or @mention a teammate…",
    "Queue for CoCo or @mention…",
    "Queue for CoCo…",
  ]);
});

test("the full hint is kept while the chat column is wide enough", () => {
  assert.equal(tierAt(false, true, justFits("Message CoCo or @mention a teammate or device…")),
    "Message CoCo or @mention a teammate or device…");
  assert.equal(tierAt(true, true, justFits("Queue a message for CoCo or @mention a teammate or device…")),
    "Queue a message for CoCo or @mention a teammate or device…");
});

test("the hint steps down instead of wrapping when a pixel is missing", () => {
  const idle = "Message CoCo or @mention a teammate or device…";
  assert.equal(tierAt(false, true, onePixelShort(idle)), "Message CoCo or @mention a teammate…");
  assert.equal(tierAt(false, true, onePixelShort("Message CoCo or @mention a teammate…")), "Message CoCo or @mention…");
  assert.equal(tierAt(false, true, onePixelShort("Message CoCo or @mention…")), "Message CoCo…");

  const running = "Queue a message for CoCo or @mention a teammate…";
  assert.equal(tierAt(true, false, onePixelShort(running)), "Queue for CoCo or @mention…");
  assert.equal(tierAt(true, false, onePixelShort("Queue for CoCo or @mention…")), "Queue for CoCo…");
});

test("a narrow chat column still shows a hint that fits", () => {
  // A 220px column leaves ~165px for the placeholder inside composer + textarea paddings.
  assert.equal(tierAt(false, false, 165), "Message CoCo or @mention…");
  assert.equal(tierAt(true, true, 165), "Queue for CoCo or @mention…");
  assert.equal(tierAt(false, false, 120), "Message CoCo…");
  assert.equal(tierAt(false, true, 300), "Message CoCo or @mention a teammate or device…");
});

test("every picked hint fits the width it was picked for", () => {
  for (const running of [false, true]) {
    for (const hasPeers of [false, true]) {
      const tiers = teamChatPlaceholderTiers(running, hasPeers);
      for (let available = 100; available <= 400; available += 5) {
        const text = tierAt(running, hasPeers, available);
        const shortest = tiers[tiers.length - 1];
        assert.ok(
          measure(text) <= available - 2 || text === shortest,
          `"${text}" (${measure(text)}px) must fit ${available}px`,
        );
      }
    }
  }
});
