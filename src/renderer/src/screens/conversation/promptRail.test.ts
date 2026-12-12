import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseHTML } from "linkedom";

import {
  PROMPT_RAIL_ACTIVE_OFFSET,
  PROMPT_RAIL_BULGE,
  PROMPT_RAIL_PITCH,
  PROMPT_RAIL_SCALE,
  PROMPT_RAIL_TOP_INSET,
  activePromptIndex,
  fisheyeOffsetX,
  fisheyeWeight,
  hottestPromptIndex,
  mountPromptRail,
  promptJumpTop,
  promptRailScale,
} from "./promptRail.js";

const dom = parseHTML("<!doctype html><html><body></body></html>");

const frames = new Map<number, () => void>();
let nextFrameId = 0;

Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  Event: dom.window.Event,
  requestAnimationFrame: (callback: () => void) => {
    nextFrameId += 1;
    frames.set(nextFrameId, callback);
    return nextFrameId;
  },
  cancelAnimationFrame: (id: number) => {
    frames.delete(id);
  },
});

/** Run queued animation frames (each frame may queue the next one). */
function flushFrames(limit = 60): number {
  let ran = 0;
  while (frames.size > 0 && ran < limit) {
    const [id, callback] = frames.entries().next().value as [number, () => void];
    frames.delete(id);
    callback();
    ran += 1;
  }
  return ran;
}

function rect(top: number, height: number, width = 48): DOMRect {
  return {
    top,
    bottom: top + height,
    height,
    left: 0,
    right: width,
    width,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

type RailFixture = {
  rail: HTMLElement;
  scroller: HTMLElement;
  rows: HTMLElement[];
  rowTops: number[];
  scrollTop(): number;
};

function makeRail(count = 5): RailFixture {
  document.body.replaceChildren();
  frames.clear();
  const scroller = document.createElement("div");
  scroller.className = "conversation-messages";
  scroller.getBoundingClientRect = () => rect(100, 600, 900);
  let top = 0;
  const scrollHeight = Math.max(600, count * 300 + 300);
  Object.defineProperty(scroller, "scrollTop", {
    get: () => top,
    set: (value: number) => {
      top = value;
    },
    configurable: true,
  });
  Object.defineProperty(scroller, "clientHeight", {
    get: () => 600,
    configurable: true,
  });
  Object.defineProperty(scroller, "scrollHeight", {
    get: () => scrollHeight,
    configurable: true,
  });
  const rail = document.createElement("div");
  rail.className = "conversation-prompt-rail";
  rail.hidden = true;
  const rows: HTMLElement[] = [];
  const rowTops: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const rowTop = 100 + i * 300;
    rowTops.push(rowTop);
    const shell = document.createElement("div");
    shell.className = "conversation-turn";
    shell.getBoundingClientRect = () => rect(rowTop - top, 280, 900);
    const row = document.createElement("div");
    row.className = "conversation-msg-user";
    const text = document.createElement("div");
    text.className = "message-part-text";
    text.textContent = `prompt ${i + 1}`;
    row.append(text);
    // rect.top tracks the scroll position, like a real element inside the scroller.
    row.getBoundingClientRect = () => rect(rowTop - top, 60, 900);
    shell.append(row);
    scroller.append(shell);
    rows.push(row);
  }
  document.body.append(scroller, rail);
  return { rail, scroller, rows, rowTops, scrollTop: () => top };
}

function mount(fixture: RailFixture) {
  const binding = mountPromptRail({
    rail: fixture.rail,
    scroller: fixture.scroller,
    getRows: () => fixture.rows,
    textOf: (row) => row.textContent ?? null,
  });
  binding.render();
  return binding;
}

function dotAt(rail: HTMLElement, index: number): HTMLButtonElement {
  return rail.querySelectorAll<HTMLButtonElement>(".conversation-prompt-dot")[index]!;
}

function click(dot: HTMLButtonElement): void {
  dot.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
}

test("fisheye weight peaks at the pointer and falls to zero at the radius", () => {
  assert.equal(fisheyeWeight(0), 1);
  assert.equal(fisheyeWeight(26), 0);
  assert.equal(fisheyeWeight(40), 0);
  const mid = fisheyeWeight(13);
  assert.ok(mid > 0.4 && mid < 0.6, `mid weight ${mid}`);
  assert.equal(fisheyeWeight(13), fisheyeWeight(-13));
});

test("fisheye horizontal offset tracks pointer symmetrically left and right", () => {
  assert.equal(fisheyeOffsetX(0, 24, 1), 0);
  assert.equal(fisheyeOffsetX(24, 24, 1), PROMPT_RAIL_BULGE);
  assert.equal(fisheyeOffsetX(-24, 24, 1), -PROMPT_RAIL_BULGE);
  assert.equal(fisheyeOffsetX(12, 24, 1), PROMPT_RAIL_BULGE / 2);
  assert.equal(fisheyeOffsetX(-12, 24, 1), -PROMPT_RAIL_BULGE / 2);
  assert.equal(fisheyeOffsetX(60, 24, 0.5), PROMPT_RAIL_BULGE * 0.5);
  assert.equal(fisheyeOffsetX(-60, 24, 0.5), -PROMPT_RAIL_BULGE * 0.5);
  assert.equal(fisheyeOffsetX(12, 0, 1), 0);
  assert.equal(fisheyeOffsetX(Number.NaN, 24, 1), 0);
});

test("only the closest dot above the threshold is hot", () => {
  assert.equal(hottestPromptIndex([0, 0.02, 0.9, 0.5]), 2);
  assert.equal(hottestPromptIndex([0, 0.01]), -1);
  assert.equal(hottestPromptIndex([]), -1);
});

test("rail fit scale compresses only when the stack overflows", () => {
  assert.equal(promptRailScale(92, 400), 1);
  assert.equal(promptRailScale(92, 92), 1);
  assert.equal(promptRailScale(900, 450), 0.5);
  assert.equal(promptRailScale(9000, 450), 0.42);
  assert.equal(promptRailScale(92, 0), 1);
});

test("jump offset keeps the prompt below the top inset", () => {
  assert.equal(promptJumpTop(1000, 200, 400), 400 + 1000 - 200 - 24);
  assert.equal(promptJumpTop(0, 200, 100), 0);
  assert.equal(promptJumpTop(Number.NaN, 200, 100), 0);
});

test("rail renders one dot per prompt and hides below two prompts", () => {
  const fixture = makeRail(1);
  const binding = mount(fixture);
  assert.equal(fixture.rail.hidden, true);
  assert.equal(fixture.rail.querySelectorAll(".conversation-prompt-dot").length, 0);

  fixture.rows.push(...makeRail(3).rows);
  binding.render();
  assert.equal(fixture.rail.hidden, false);
  const dots = fixture.rail.querySelectorAll<HTMLButtonElement>(".conversation-prompt-dot");
  assert.equal(dots.length, 4);
  assert.equal(dots[0]!.getAttribute("aria-label"), "Jump to prompt 1");
  assert.equal(dots[3]!.dataset.promptIndex, "3");

  binding.dispose();
  assert.equal(fixture.rail.querySelectorAll(".conversation-prompt-dot").length, 0);
});

test("clicking a dot keeps scrolling to that prompt even when the scroll is adjusted", () => {
  const fixture = makeRail();
  const binding = mount(fixture);

  let intent = false;
  fixture.scroller.addEventListener("conversation-scroll-intent", () => {
    intent = true;
  });

  click(dotAt(fixture.rail, 3));
  assert.equal(intent, true, "jumping asks auto-scroll to stop following");

  // One frame in: still short of the target, and the jump keeps going.
  flushFrames(1);
  const afterFirstFrame = fixture.scrollTop();
  assert.ok(afterFirstFrame > 0, `first frame moves: ${afterFirstFrame}`);
  assert.ok(frames.size > 0, "the jump schedules the next frame");

  // The turn virtualizer compensates scrollTop while restoring a parked turn.
  const compensated = fixture.scrollTop() - 120;
  (fixture.scroller as HTMLElement).scrollTop = compensated;

  flushFrames(80);
  // target = scrollTop + rowTop - viewportTop - inset = 0 + 1000 - 100 - 24
  assert.equal(fixture.scrollTop(), 1000 - 100 - PROMPT_RAIL_TOP_INSET);
  assert.equal(frames.size, 0, "the jump stops on its own");
  binding.dispose();
});

test("a jump targets the turn shell when the prompt row itself was parked", () => {
  const fixture = makeRail(3);
  // The virtualizer moved the row into a fragment: it reports a zero rect while the
  // shell keeps its height and position.
  const row = fixture.rows[2]!;
  const shell = row.parentElement!;
  row.getBoundingClientRect = () => rect(0, 0, 0);
  shell.getBoundingClientRect = () => rect(800 - fixture.scrollTop(), 280, 900);

  const binding = mount(fixture);
  click(dotAt(fixture.rail, 2));
  flushFrames(80);

  assert.equal(fixture.scrollTop(), 800 - 100 - PROMPT_RAIL_TOP_INSET);
  binding.dispose();
});

test("real user scrolling cancels an in-flight jump", () => {
  const fixture = makeRail();
  const binding = mount(fixture);

  click(dotAt(fixture.rail, 4));
  flushFrames(1);
  const reached = fixture.scrollTop();
  assert.ok(reached > 0);

  fixture.scroller.dispatchEvent(new dom.window.Event("wheel", { bubbles: true }));
  assert.equal(frames.size, 0, "no frame is left queued after a wheel");

  flushFrames(40);
  assert.equal(fixture.scrollTop(), reached, "the jump does not fight the user");
  binding.dispose();
});

test("pointer movement bulges only the dots inside the fisheye radius", () => {
  const fixture = makeRail();
  const binding = mount(fixture);
  const dots = Array.from(
    fixture.rail.querySelectorAll<HTMLButtonElement>(".conversation-prompt-dot"),
  );
  for (const [index, dot] of dots.entries()) {
    const top = index * PROMPT_RAIL_PITCH;
    dot.getBoundingClientRect = () => rect(top, PROMPT_RAIL_PITCH);
  }

  const dispatchMove = (clientX: number, clientY: number) => {
    const move = new dom.window.Event("pointermove", { bubbles: true }) as unknown as PointerEvent;
    Object.defineProperty(move, "clientX", { value: clientX });
    Object.defineProperty(move, "clientY", { value: clientY });
    fixture.rail.dispatchEvent(move);
  };

  const dot2Y = PROMPT_RAIL_PITCH * 2 + PROMPT_RAIL_PITCH / 2;

  dispatchMove(24, 400);
  for (const dot of dots) {
    assert.equal(dot.classList.contains("is-hot"), false);
    assert.equal(dot.style.getPropertyValue("--sx"), "1.000");
    assert.equal(dot.style.getPropertyValue("--tx"), "0.00px");
  }

  // Right edge of the 48px rail pulls dots to the right.
  dispatchMove(48, dot2Y);
  const hot = dots.flatMap((dot, index) => (dot.classList.contains("is-hot") ? [index] : []));
  assert.deepEqual(hot, [2], "only the nearest dot is highlighted");
  assert.equal(dots[2]!.style.getPropertyValue("--sx"), PROMPT_RAIL_SCALE.toFixed(3));
  assert.equal(dots[2]!.style.getPropertyValue("--tx"), `${PROMPT_RAIL_BULGE.toFixed(2)}px`);
  const neighbourRightTx = Number.parseFloat(dots[0]!.style.getPropertyValue("--tx"));
  assert.ok(
    neighbourRightTx > 0 && neighbourRightTx < PROMPT_RAIL_BULGE,
    `neighbour follows rightward less than focused dot: ${neighbourRightTx}`,
  );
  const neighbourScale = Number.parseFloat(dots[0]!.style.getPropertyValue("--sx"));
  assert.ok(
    Number.isFinite(neighbourScale) && neighbourScale > 1 && neighbourScale < PROMPT_RAIL_SCALE,
    `neighbour bulges less than the hovered dot: ${neighbourScale}`,
  );

  // Horizontal centre keeps the dots aligned with zero horizontal shift.
  dispatchMove(24, dot2Y);
  assert.equal(dots[2]!.style.getPropertyValue("--sx"), PROMPT_RAIL_SCALE.toFixed(3));
  assert.equal(dots[2]!.style.getPropertyValue("--tx"), "0.00px");

  // Left edge of the 48px rail pulls dots symmetrically to the left.
  dispatchMove(0, dot2Y);
  assert.equal(dots[2]!.style.getPropertyValue("--sx"), PROMPT_RAIL_SCALE.toFixed(3));
  assert.equal(dots[2]!.style.getPropertyValue("--tx"), `${(-PROMPT_RAIL_BULGE).toFixed(2)}px`);
  const neighbourLeftTx = Number.parseFloat(dots[0]!.style.getPropertyValue("--tx"));
  assert.equal(neighbourLeftTx, -neighbourRightTx);

  // Scaled-down items still normalise horizontal offset against the full rail width.
  fixture.rail.getBoundingClientRect = () => rect(0, 50, 48);
  for (const [index, dot] of dots.entries()) {
    dot.getBoundingClientRect = () => ({ ...rect(index * PROMPT_RAIL_PITCH, PROMPT_RAIL_PITCH, 24), left: 12, right: 36, x: 12 });
  }
  dispatchMove(12, dot2Y);
  assert.equal(dots[2]!.style.getPropertyValue("--tx"), `${(-PROMPT_RAIL_BULGE / 2).toFixed(2)}px`);

  fixture.rail.dispatchEvent(new dom.window.Event("pointerleave", { bubbles: true }));
  assert.equal(dots[2]!.classList.contains("is-hot"), false);
  assert.equal(dots[2]!.style.getPropertyValue("--sx"), "");
  binding.dispose();
});

test("activePromptIndex tracks scroll position and highlights latest prompt at bottom", () => {
  assert.equal(
    activePromptIndex([], { viewportTop: 100, scrollTop: 0, clientHeight: 600, scrollHeight: 1500 }),
    -1,
  );
  // At top of scrollable transcript -> first prompt
  assert.equal(
    activePromptIndex([100, 400, 700, 1000], {
      viewportTop: 100,
      scrollTop: 0,
      clientHeight: 600,
      scrollHeight: 1500,
    }),
    0,
  );
  // Mid-scroll: prompt 2 is at viewportTop + 24 (above reading line), prompt 3 is below
  assert.equal(
    activePromptIndex(
      [-576, -276, 124, 424],
      { viewportTop: 100, scrollTop: 676, clientHeight: 600, scrollHeight: 1800 },
      PROMPT_RAIL_ACTIVE_OFFSET,
    ),
    2,
  );
  // Resting at bottom (even when trailing turns are short and below reading line) -> last prompt
  assert.equal(
    activePromptIndex([100, 260, 420], {
      viewportTop: 100,
      scrollTop: 900,
      clientHeight: 600,
      scrollHeight: 1500,
    }),
    2,
  );
  // Short non-scrollable conversation -> latest prompt
  assert.equal(
    activePromptIndex([100, 240], {
      viewportTop: 100,
      scrollTop: 0,
      clientHeight: 600,
      scrollHeight: 400,
    }),
    1,
  );
});

test("scrolling and jumping keep the active dot synced to the current prompt", () => {
  const fixture = makeRail(5);
  const binding = mount(fixture);

  const activeIndices = () =>
    Array.from(fixture.rail.querySelectorAll<HTMLButtonElement>(".conversation-prompt-dot"))
      .flatMap((dot, index) => (dot.classList.contains("is-active") ? [index] : []));

  assert.deepEqual(activeIndices(), [0], "starts on prompt 0 at scrollTop 0");
  assert.equal(dotAt(fixture.rail, 0).getAttribute("aria-current"), "true");

  // Scroll down so prompt 2 is near the top of the viewport.
  (fixture.scroller as HTMLElement).scrollTop = 600 - PROMPT_RAIL_TOP_INSET;
  fixture.scroller.dispatchEvent(new dom.window.Event("scroll"));
  assert.deepEqual(activeIndices(), [2], "scroll highlights prompt 2");
  assert.equal(dotAt(fixture.rail, 0).getAttribute("aria-current"), null);
  assert.equal(dotAt(fixture.rail, 2).getAttribute("aria-current"), "true");

  // Scroll all the way to the bottom -> highlights last prompt.
  (fixture.scroller as HTMLElement).scrollTop = 1200;
  fixture.scroller.dispatchEvent(new dom.window.Event("scroll"));
  assert.deepEqual(activeIndices(), [4], "bottom scroll highlights latest prompt");

  // Clicking dot 1 immediately highlights dot 1 even before frames run.
  click(dotAt(fixture.rail, 1));
  assert.deepEqual(activeIndices(), [1], "clicking a dot immediately marks it active");
  flushFrames(80);
  assert.deepEqual(activeIndices(), [1], "landing keeps clicked dot active");

  binding.dispose();
});

test("active dot measures parked turns via shellOf", () => {
  const fixture = makeRail(4);
  const parkedRow = fixture.rows[2]!;
  const parkedShell = parkedRow.parentElement!;
  // Detach row to simulate a turn parked in a DocumentFragment by the virtualizer.
  parkedRow.remove();
  parkedRow.getBoundingClientRect = () => rect(0, 0, 0);

  const binding = mountPromptRail({
    rail: fixture.rail,
    scroller: fixture.scroller,
    getRows: () => fixture.rows,
    textOf: (row) => row.textContent ?? null,
    shellOf: (row) => (row === parkedRow ? parkedShell : row.closest(".conversation-turn")),
  });
  binding.render();

  (fixture.scroller as HTMLElement).scrollTop = 600 - PROMPT_RAIL_TOP_INSET;
  fixture.scroller.dispatchEvent(new dom.window.Event("scroll"));

  assert.equal(dotAt(fixture.rail, 2).classList.contains("is-active"), true);
  binding.dispose();
});

test("CSS supports Dev Mode prompt rail and dark/light dot palette", () => {
  const conversationCss = readFileSync(new URL("./conversation.css", import.meta.url), "utf8");
  const devmodeCss = readFileSync(new URL("../../devmode/devmode.css", import.meta.url), "utf8");

  assert.match(conversationCss, /\.conversation-messages-list\s*\{[^}]*padding:\s*24px var\(--conversation-side-inset\) 12px;/);
  assert.doesNotMatch(
    conversationCss.match(/\.conversation-messages-list\s*\{[^}]*\}/)?.[0] ?? "",
    /padding-left:/,
    "messages list keeps symmetric side padding when prompt rail is hidden",
  );
  assert.match(
    conversationCss,
    /\.conversation-screen:has\(>\s*\.conversation-prompt-rail:not\(\[hidden\]\)\)\s+\.conversation-messages-list\s*\{[^}]*padding-left:\s*calc\(\s*var\(--conversation-side-inset\)\s*\+\s*var\(--conversation-prompt-rail-gutter\)\s*\)/,
  );
  assert.doesNotMatch(
    conversationCss.match(/(^|\n)\.conversation-footer\s*\{[^}]*\}/)?.[0] ?? "",
    /padding-left:/,
    "composer footer keeps symmetric side padding when prompt rail is hidden",
  );
  assert.match(
    conversationCss,
    /\.conversation-screen:not\(\.conversation-transcript-only\):has\(\s*>\s*\.conversation-prompt-rail:not\(\[hidden\]\)\s*\)\s*>\s*\.conversation-footer\s*\{[^}]*padding-left:\s*calc\(\s*var\(--conversation-footer-inline-inset\)\s*\+\s*var\(--conversation-prompt-rail-gutter\)\s*\)/,
  );
  assert.match(
    conversationCss,
    /\.conversation-prompt-rail\s*\{[^}]*top:\s*0;[^}]*bottom:\s*0;[^}]*margin:\s*auto 0;[^}]*justify-content:\s*center;/,
  );
  assert.match(
    conversationCss,
    /\.conversation-prompt-rail-items\s*\{[^}]*width:\s*100%;/,
  );
  assert.match(
    conversationCss,
    /\.conversation-prompt-dot\s*\{[^}]*--dot-scale:\s*0\.8;/,
  );
  assert.match(
    conversationCss,
    /\.conversation-prompt-dot::before\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0;[^}]*margin:\s*auto;[^}]*width:\s*6px;[^}]*height:\s*6px;[^}]*var\(--dot-scale, 0\.8\)/,
  );
  assert.match(
    conversationCss,
    /\.conversation-prompt-dot\.is-active\s*\{[^}]*--dot-scale:\s*1\.067;/,
  );
  assert.match(
    conversationCss,
    /\.conversation-prompt-dot\.is-active::before\s*\{[^}]*animation:\s*conversation-prompt-dot-blink/,
  );
  assert.match(conversationCss, /@keyframes conversation-prompt-dot-blink\s*\{/);
  assert.match(conversationCss, /:root\[data-theme="light"\]\s+\.conversation-prompt-dot::before\s*\{[^}]*var\(--accent-rgb\)/);
  assert.match(conversationCss, /:root\[data-theme="light"\]\s+\.conversation-prompt-dot\.is-active::before\s*\{[^}]*var\(--accent-rgb\)/);
  assert.match(devmodeCss, /\.devmode-chat-body\s+\.conversation-screen\s*\{[^}]*--conversation-prompt-rail-width:/);
  assert.match(devmodeCss, /\.devmode-chat-body\s+\.conversation-prompt-rail:not\(\[hidden\]\)\s*\{[^}]*display:\s*flex/);
});

test("following mode always resets active dot to the latest prompt", () => {
  const fixture = makeRail(5);
  let following = true;
  const binding = mountPromptRail({
    rail: fixture.rail,
    scroller: fixture.scroller,
    getRows: () => fixture.rows,
    textOf: (row) => row.textContent ?? null,
    isFollowing: () => following,
  });
  binding.render();

  // Even before scrollTop settles to bottom (e.g. right after exiting Dev Mode),
  // following mode immediately highlights the latest prompt dot.
  assert.equal(dotAt(fixture.rail, 4).classList.contains("is-active"), true);

  // Clicking dot 1 pauses following and pins dot 1.
  following = false;
  click(dotAt(fixture.rail, 1));
  assert.equal(dotAt(fixture.rail, 1).classList.contains("is-active"), true);
  assert.equal(dotAt(fixture.rail, 4).classList.contains("is-active"), false);

  // Resuming follow-scroll clears the pin and resets active dot to latest.
  following = true;
  binding.syncActive();
  assert.equal(dotAt(fixture.rail, 4).classList.contains("is-active"), true);
  assert.equal(dotAt(fixture.rail, 1).classList.contains("is-active"), false);
  binding.dispose();
});

test("fisheye resets when pointer moves outside rail, cancels, or window blurs without pointerleave", () => {
  const fixture = makeRail(4);
  fixture.rail.getBoundingClientRect = () => rect(100, 40, 48);
  const binding = mount(fixture);
  const dots = Array.from(
    fixture.rail.querySelectorAll<HTMLButtonElement>(".conversation-prompt-dot"),
  );
  for (const [index, dot] of dots.entries()) {
    dot.getBoundingClientRect = () => rect(100 + index * PROMPT_RAIL_PITCH, PROMPT_RAIL_PITCH, 48);
  }

  const hoverDot1 = () => {
    const move = new dom.window.Event("pointermove", { bubbles: true }) as unknown as PointerEvent;
    Object.defineProperty(move, "clientX", { value: 24 });
    Object.defineProperty(move, "clientY", { value: 100 + PROMPT_RAIL_PITCH + PROMPT_RAIL_PITCH / 2 });
    fixture.rail.dispatchEvent(move);
    assert.equal(dots[1]!.classList.contains("is-hot"), true);
  };

  // Case 1: document receives pointermove outside rail without rail pointerleave.
  hoverDot1();
  const outsideMove = new dom.window.Event("pointermove", { bubbles: true }) as unknown as PointerEvent;
  Object.defineProperty(outsideMove, "clientX", { value: 300 });
  Object.defineProperty(outsideMove, "clientY", { value: 250 });
  fixture.scroller.dispatchEvent(outsideMove);
  assert.equal(dots[1]!.classList.contains("is-hot"), false);
  assert.equal(dots[1]!.style.getPropertyValue("--tx"), "");
  assert.equal(dots[1]!.style.getPropertyValue("--sx"), "");

  // Case 2: pointercancel resets fisheye.
  hoverDot1();
  fixture.rail.dispatchEvent(new dom.window.Event("pointercancel", { bubbles: true }));
  assert.equal(dots[1]!.classList.contains("is-hot"), false);
  assert.equal(dots[1]!.style.getPropertyValue("--sx"), "");

  // Case 3: window blur resets fisheye.
  hoverDot1();
  dom.window.dispatchEvent(new dom.window.Event("blur"));
  assert.equal(dots[1]!.classList.contains("is-hot"), false);
  assert.equal(dots[1]!.style.getPropertyValue("--sx"), "");

  // Case 4: document pointerout with null relatedTarget (leaving window / entering drag region).
  hoverDot1();
  const out = new dom.window.Event("pointerout", { bubbles: true });
  Object.defineProperty(out, "relatedTarget", { value: null });
  fixture.rail.dispatchEvent(out);
  assert.equal(dots[1]!.classList.contains("is-hot"), false);
  assert.equal(dots[1]!.style.getPropertyValue("--tx"), "");

  binding.dispose();
});

test("post-render settle frame refits rail scale after layout settles", () => {
  const fixture = makeRail(20);
  // Simulate transient small rail height during Dev Mode -> Agent Mode transition.
  let railHeight = 100;
  Object.defineProperty(fixture.rail, "clientHeight", {
    configurable: true,
    get: () => railHeight,
  });

  const binding = mount(fixture);
  const items = fixture.rail.querySelector<HTMLElement>(".conversation-prompt-rail-items")!;
  assert.equal(items.style.transform, "scale(0.500)");

  // Layout settles to full Agent Mode height on next animation frame.
  railHeight = 400;
  flushFrames(2);
  assert.equal(items.style.transform, "", "settle frame clears stale transition scale");

  binding.dispose();
});
