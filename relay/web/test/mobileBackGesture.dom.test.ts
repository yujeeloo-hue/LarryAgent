import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { parseHTML } from "linkedom";
import { installMobileBackGesture } from "../src/mobileBackGesture.js";

function browser(t: TestContext) {
  const dom = parseHTML(`<!doctype html><html><body><div class="layout"><main class="main">
    <section class="view" hidden><button class="m-back">Hidden Back</button></section>
    <section class="view"><button class="m-back">Back</button><div class="content">Page</div>
      <textarea></textarea><button class="action">Action</button><pre><code>Code</code></pre>
      <div class="horizontal"><span>Scrollable</span></div></section>
  </main></div></body></html>`);
  const { document, window } = dom;
  const media = { matches: true };
  const viewport = { scale: 1 };
  Object.assign(window, {
    matchMedia: () => media,
    visualViewport: viewport,
    getSelection: () => ({ isCollapsed: true }),
    getComputedStyle: () => ({ overflowX: "auto" }),
  });
  const previous = { window: globalThis.window, document: globalThis.document, Element: globalThis.Element };
  Object.assign(globalThis, { window, document, Element: dom.Element });
  const layout = document.querySelector<HTMLElement>(".layout")!;
  const back = document.querySelector<HTMLButtonElement>(".view:not([hidden]) .m-back")!;
  let backs = 0;
  back.addEventListener("click", () => { backs++; });
  const dispose = installMobileBackGesture(() => layout);
  t.after(() => { dispose(); Object.assign(globalThis, previous); });
  const emit = (type: string, x: number, y: number, selector = ".content", count = 1, time = 0, cancelable = true) => {
    const event = new window.Event(type, { bubbles: true, cancelable });
    const touch = { identifier: 1, clientX: x, clientY: y };
    Object.defineProperties(event, {
      touches: { value: type === "touchend" ? [] : Array(count).fill(touch) },
      changedTouches: { value: [touch] },
      timeStamp: { value: time },
    });
    document.querySelector(selector)!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const swipe = (selector = ".content", dx = 120, dy = 5, duration = 200) => {
    emit("touchstart", 40, 150, selector);
    const prevented = emit("touchmove", 40 + dx, 150 + dy, selector, 1, duration / 2);
    emit("touchend", 40 + dx, 150 + dy, selector, 1, duration);
    return prevented;
  };
  return { window, document, layout, back, media, viewport, emit, swipe, dispose, backs: () => backs };
}

test("right swipe invokes the current page's Back once; hidden pages are ignored", (t) => {
  const b = browser(t);
  assert.equal(b.swipe(), true);
  assert.equal(b.backs(), 1);
  b.emit("touchend", 140, 155);
  assert.equal(b.backs(), 1);
});

test("left, vertical, diagonal, short and slow gestures cannot navigate", (t) => {
  const b = browser(t);
  for (const [dx, dy, duration] of [[-120, 0, 200], [5, 100, 200], [80, 80, 200], [40, 0, 200], [120, 0, 1500]]) {
    b.swipe(".content", dx, dy, duration);
  }
  b.emit("touchstart", 40, 150);
  assert.equal(b.emit("touchmove", 42, 185), false);
  b.emit("touchmove", 200, 190);
  b.emit("touchend", 200, 190);
  assert.equal(b.backs(), 0);
});

test("editing, controls, code and horizontal scrollers keep their native gestures", (t) => {
  const b = browser(t);
  const horizontal = b.document.querySelector(".horizontal")!;
  Object.defineProperties(horizontal, { scrollWidth: { value: 500 }, clientWidth: { value: 200 } });
  for (const selector of ["textarea", ".action", "code", ".horizontal span"]) {
    assert.equal(b.swipe(selector), false, selector);
  }
  b.window.getSelection = () => ({ isCollapsed: false }) as unknown as Selection;
  assert.equal(b.swipe(), false);
  assert.equal(b.backs(), 0);
});

test("desktop, zoom, multitouch, cancellation and rotation do not navigate", (t) => {
  const b = browser(t);
  b.media.matches = false;
  b.swipe();
  b.media.matches = true;
  b.viewport.scale = 1.2;
  b.swipe();
  b.viewport.scale = 1;
  b.emit("touchstart", 40, 150);
  b.emit("touchmove", 70, 150, ".content", 2);
  b.emit("touchend", 160, 150);
  for (const type of ["touchcancel", "orientationchange", "resize", "popstate", "hashchange"]) {
    b.emit("touchstart", 40, 150);
    b.emit("touchmove", 100, 150);
    if (type === "touchcancel") b.emit(type, 100, 150);
    else b.window.dispatchEvent(new b.window.Event(type));
    b.emit("touchend", 160, 150);
  }
  b.emit("touchstart", 40, 150);
  b.emit("touchmove", 100, 150, ".content", 1, 100, false);
  b.emit("touchend", 160, 150);
  assert.equal(b.backs(), 0);
});

test("sheets, dialogs and the Files panel prevent navigation of the page underneath", (t) => {
  const b = browser(t);
  for (const className of ["sheet-scrim is-open", "th-overlay", "files-panel"]) {
    const overlay = b.document.createElement("div");
    overlay.className = className;
    b.document.body.append(overlay);
    assert.equal(b.swipe(), false);
    overlay.remove();
  }
  const closedPanel = b.document.createElement("div");
  closedPanel.className = "files-panel";
  closedPanel.hidden = true;
  b.document.body.append(closedPanel);
  b.swipe();
  assert.equal(b.backs(), 1);
});

test("a nested page follows its own Back action, while home and stale gestures have none", (t) => {
  const b = browser(t);
  b.back.hidden = true;
  b.back.remove();
  b.swipe();
  assert.equal(b.backs(), 0);
  const nested = b.document.createElement("section");
  nested.className = "view";
  nested.innerHTML = '<button class="m-back">Back to Manage</button><div class="nested">Memory</div>';
  b.document.querySelector(".view:not([hidden])")!.setAttribute("hidden", "");
  b.document.querySelector(".main")!.append(nested);
  let destination = "Memory";
  nested.querySelector("button")!.addEventListener("click", () => { destination = "Manage"; });
  b.swipe(".nested");
  assert.equal(destination, "Manage");
  b.emit("touchstart", 40, 150, ".nested");
  b.emit("touchmove", 100, 150, ".nested");
  nested.hidden = true;
  b.emit("touchend", 160, 150, ".nested");
  assert.equal(b.backs(), 0);
  b.dispose();
  nested.hidden = false;
  destination = "Memory";
  b.swipe(".nested");
  assert.equal(destination, "Memory");
});

test("left screen edge touches yield on history-backed Manage views and still work on non-history views like #convView", (t) => {
  const b = browser(t);
  const view = b.document.querySelector<HTMLElement>(".view:not([hidden])")!;
  view.id = "manageView";
  for (const startX of [0, 8, 20, 31]) {
    b.emit("touchstart", startX, 150, ".content", 1, 0);
    assert.equal(b.emit("touchmove", startX + 140, 150, ".content", 1, 100), false);
    b.emit("touchend", startX + 140, 150, ".content", 1, 120);
  }
  assert.equal(b.backs(), 0);

  b.emit("touchstart", 32, 150, ".content", 1, 0);
  assert.equal(b.emit("touchmove", 172, 150, ".content", 1, 100), true);
  b.emit("touchend", 172, 150, ".content", 1, 120);
  assert.equal(b.backs(), 1);

  view.id = "convView";
  b.emit("touchstart", 8, 150, ".content", 1, 0);
  assert.equal(b.emit("touchmove", 148, 150, ".content", 1, 100), true);
  b.emit("touchend", 148, 150, ".content", 1, 120);
  assert.equal(b.backs(), 2);
});

test("sliding back left cancels navigation even after passing the distance threshold", (t) => {
  const b = browser(t);
  b.emit("touchstart", 40, 150, ".content", 1, 0);
  b.emit("touchmove", 280, 150, ".content", 1, 140);
  b.emit("touchmove", 220, 150, ".content", 1, 200);
  b.emit("touchend", 220, 150, ".content", 1, 210);
  assert.equal(b.backs(), 0);

  b.emit("touchstart", 40, 150, ".content", 1, 0);
  b.emit("touchmove", 260, 150, ".content", 1, 100);
  b.emit("touchmove", 140, 150, ".content", 1, 300);
  b.emit("touchend", 140, 150, ".content", 1, 600);
  assert.equal(b.backs(), 0);

  b.emit("touchstart", 40, 150, ".content", 1, 0);
  b.emit("touchmove", 240, 150, ".content", 1, 300);
  b.emit("touchend", 240, 150, ".content", 1, 1800);
  assert.equal(b.backs(), 1);
});

test("interactive drag tracks finger, snaps back on cancel, and finishes from current offset on commit", async (t) => {
  const dom = parseHTML(`<!doctype html><html><body><div class="app"><div class="layout"><aside class="session-col"></aside><main class="main">
    <section class="view"><button class="m-back">Back</button><div class="content">Page</div></section>
  </main></div></div></body></html>`);
  const { document, window } = dom;
  const media = { matches: true };
  Object.assign(window, {
    matchMedia: () => media,
    visualViewport: { scale: 1 },
    getSelection: () => ({ isCollapsed: true }),
    getComputedStyle: () => ({ overflowX: "visible" }),
    innerWidth: 390,
  });
  const previous = { window: globalThis.window, document: globalThis.document, Element: globalThis.Element };
  Object.assign(globalThis, { window, document, Element: dom.Element });
  const layout = document.querySelector<HTMLElement>(".layout")!;
  const main = document.querySelector<HTMLElement>(".main")!;
  const sessionCol = document.querySelector<HTMLElement>(".session-col")!;
  const back = document.querySelector<HTMLButtonElement>(".m-back")!;
  const recorded: Array<{ target: HTMLElement; keyframes: Keyframe[] }> = [];
  const attachAnimate = (el: HTMLElement) => {
    Object.assign(el, {
      getBoundingClientRect: () => ({ width: 390, top: 0 }),
      animate: (keyframes: Keyframe[]) => {
        recorded.push({ target: el, keyframes });
        return { finished: Promise.resolve(), cancel() {} };
      },
    });
  };
  attachAnimate(main);
  attachAnimate(sessionCol);
  let backs = 0;
  let sawSwipeCommitted = false;
  back.addEventListener("click", () => {
    backs += 1;
    if (layout.dataset.swipeCommitted === "1") {
      sawSwipeCommitted = true;
      delete layout.dataset.swipeCommitted;
    }
  });
  const dispose = installMobileBackGesture(() => layout);
  t.after(() => { dispose(); Object.assign(globalThis, previous); });
  const emit = (type: string, x: number, y: number, time: number) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    const touch = { identifier: 1, clientX: x, clientY: y };
    Object.defineProperties(event, {
      touches: { value: type === "touchend" ? [] : [touch] },
      changedTouches: { value: [touch] },
      timeStamp: { value: time },
    });
    document.querySelector(".content")!.dispatchEvent(event);
  };

  emit("touchstart", 40, 150, 0);
  emit("touchmove", 200, 150, 100);
  assert.equal(layout.dataset.swiping, "home");
  assert.equal(main.style.transform, "translateX(160px)");
  assert.match(sessionCol.style.transform, /^translateX\(-/);
  emit("touchmove", 130, 150, 160);
  assert.equal(main.style.transform, "translateX(90px)");
  emit("touchend", 130, 150, 170);
  assert.equal(layout.dataset.returning, undefined);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(backs, 0);
  assert.equal(layout.dataset.swiping, undefined);
  assert.equal(layout.dataset.returning, undefined);
  assert.equal(main.style.transform, "");
  assert.equal(recorded.find((r) => r.target === main)?.keyframes[1]?.transform, "translateX(0px)");

  recorded.length = 0;
  emit("touchstart", 40, 150, 0);
  emit("touchmove", 260, 150, 120);
  assert.equal(main.style.transform, "translateX(220px)");
  emit("touchend", 260, 150, 130);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(backs, 1);
  assert.equal(sawSwipeCommitted, true);
  const commitAnim = recorded.find((r) => r.target === main);
  assert.equal(commitAnim?.keyframes[0]?.transform, "translateX(220px)");
  assert.equal(commitAnim?.keyframes[1]?.transform, "translateX(100%)");
});

test("manage subpage interactive swipe reveals directory underneath and cancels cleanly on slide-left", async (t) => {
  const dom = parseHTML(`<!doctype html><html><body><div class="app"><div class="layout"><main class="main">
    <section class="view" id="manageView">
      <div class="view-head"><button class="m-back">Back</button></div>
      <div class="manage-navigation-layout">
        <nav class="manage-navigation" hidden></nav>
        <section class="manage-body"><div class="content">Providers</div></section>
      </div>
    </section>
  </main></div></div></body></html>`);
  const { document, window } = dom;
  Object.assign(window, {
    matchMedia: () => ({ matches: true }),
    visualViewport: { scale: 1 },
    getSelection: () => ({ isCollapsed: true }),
    getComputedStyle: () => ({ overflowX: "visible" }),
    innerWidth: 390,
  });
  const previous = { window: globalThis.window, document: globalThis.document, Element: globalThis.Element };
  Object.assign(globalThis, { window, document, Element: dom.Element });
  const layout = document.querySelector<HTMLElement>(".layout")!;
  const manageLayout = document.querySelector<HTMLElement>(".manage-navigation-layout")!;
  const nav = document.querySelector<HTMLElement>(".manage-navigation")!;
  const body = document.querySelector<HTMLElement>(".manage-body")!;
  const back = document.querySelector<HTMLButtonElement>(".m-back")!;
  Object.assign(manageLayout, { getBoundingClientRect: () => ({ width: 390, top: 56 }) });
  for (const el of [nav, body]) {
    Object.assign(el, {
      getBoundingClientRect: () => ({ width: 390, top: 56 }),
      animate: () => ({ finished: Promise.resolve(), cancel() {} }),
    });
  }
  let backs = 0;
  let sawSwipeCommitted = false;
  back.addEventListener("click", () => {
    backs += 1;
    if (manageLayout.dataset.swipeCommitted === "1") {
      sawSwipeCommitted = true;
      delete manageLayout.dataset.swipeCommitted;
    }
  });
  const dispose = installMobileBackGesture(() => layout);
  t.after(() => { dispose(); Object.assign(globalThis, previous); });
  const emit = (type: string, x: number, y: number, time: number) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    const touch = { identifier: 1, clientX: x, clientY: y };
    Object.defineProperties(event, {
      touches: { value: type === "touchend" ? [] : [touch] },
      changedTouches: { value: [touch] },
      timeStamp: { value: time },
    });
    document.querySelector(".content")!.dispatchEvent(event);
  };

  emit("touchstart", 40, 150, 0);
  emit("touchmove", 180, 150, 100);
  assert.equal(nav.hidden, false);
  assert.equal(manageLayout.classList.contains("is-swiping"), true);
  assert.equal(body.style.transform, "translateX(140px)");
  emit("touchmove", 110, 150, 150);
  emit("touchend", 110, 150, 160);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(backs, 0);
  assert.equal(nav.hidden, true);
  assert.equal(manageLayout.classList.contains("is-swiping"), false);

  emit("touchstart", 40, 150, 0);
  emit("touchmove", 260, 150, 120);
  emit("touchend", 260, 150, 130);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(backs, 1);
  assert.equal(sawSwipeCommitted, true);

  backs = 0;
  Object.defineProperty(window, "location", { value: { hash: "#manage/providers" }, configurable: true });
  emit("touchstart", 40, 150, 0);
  emit("touchmove", 180, 150, 80);
  (window.location as { hash: string }).hash = "#manage";
  emit("touchend", 260, 150, 120);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(backs, 0);
  assert.equal(manageLayout.classList.contains("is-swiping"), false);
});

test("swipe-back CSS does not override animation on .main so cancelling cannot replay m-push-in", () => {
  const style = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
  const rule = style.match(/\.layout\[data-swiping="home"\]\s*>\s*\.main\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(rule.length > 0, "expected .layout[data-swiping=\"home\"] > .main rule");
  assert.doesNotMatch(rule, /\banimation\s*:/);
  const returningUnderlay = style.match(/\.layout\[data-returning="home"\]\s*>\s*:is\(\.session-col,\s*\.mobile-home-head,\s*\.mobile-fab\),\s*\.mobile-return-underlay\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(returningUnderlay, /transition:\s*none;/);
});

test("home swipe commit flushes layout before removing data-swiping so .session-col cannot replay its CSS transition", async (t) => {
  const dom = parseHTML(`<!doctype html><html><body><div class="app"><div class="layout" data-view="conv"><aside class="session-col"></aside><main class="main">
    <section class="view"><button class="m-back">Back</button><div class="content">Page</div></section>
  </main></div></div></body></html>`);
  const { document, window } = dom;
  Object.assign(window, {
    matchMedia: () => ({ matches: true }),
    visualViewport: { scale: 1 },
    getSelection: () => ({ isCollapsed: true }),
    getComputedStyle: () => ({ overflowX: "visible" }),
    innerWidth: 390,
  });
  const previous = { window: globalThis.window, document: globalThis.document, Element: globalThis.Element };
  Object.assign(globalThis, { window, document, Element: dom.Element });
  const layout = document.querySelector<HTMLElement>(".layout")!;
  const main = document.querySelector<HTMLElement>(".main")!;
  const sessionCol = document.querySelector<HTMLElement>(".session-col")!;
  const back = document.querySelector<HTMLButtonElement>(".m-back")!;
  const events: string[] = [];
  for (const el of [main, sessionCol]) {
    Object.assign(el, {
      getBoundingClientRect: () => ({ width: 390, top: 0 }),
      animate: () => ({
        finished: Promise.resolve(),
        cancel() { events.push(`cancel:${el.className}`); },
      }),
    });
  }
  Object.defineProperty(layout, "offsetWidth", {
    get() {
      events.push(`flush:view=${layout.dataset.view}:swiping=${layout.dataset.swiping ?? ""}:colTransform=${sessionCol.style.transform}`);
      return 390;
    },
  });
  back.addEventListener("click", () => {
    delete layout.dataset.swipeCommitted;
    layout.dataset.view = "home";
  });
  const dispose = installMobileBackGesture(() => layout);
  t.after(() => { dispose(); Object.assign(globalThis, previous); });
  const emit = (type: string, x: number, y: number, time: number) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    const touch = { identifier: 1, clientX: x, clientY: y };
    Object.defineProperties(event, {
      touches: { value: type === "touchend" ? [] : [touch] },
      changedTouches: { value: [touch] },
      timeStamp: { value: time },
    });
    document.querySelector(".content")!.dispatchEvent(event);
  };

  emit("touchstart", 40, 150, 0);
  emit("touchmove", 260, 150, 100);
  emit("touchend", 260, 150, 110);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const flushIndex = events.findIndex((entry) => entry.startsWith("flush:"));
  assert.notEqual(flushIndex, -1, "must flush layout while transition: none is active");
  assert.equal(events[flushIndex], "flush:view=home:swiping=home:colTransform=");
  assert.ok(events.indexOf("cancel:session-col") < flushIndex, "WAAPI animations must cancel before the style flush");
  assert.equal(layout.dataset.swiping, undefined);
});

test("Manage hashchange skips replaying return animations on native browser back and disables .session-col transition on instant home return", () => {
  const style = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
  const noTransRule = style.match(/\.layout\[data-no-transition="1"\]\s*>\s*\.session-col\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(noTransRule, /transition:\s*none;/);

  const mainSource = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  assert.match(mainSource, /window\.addEventListener\("hashchange",\s*\(\)\s*=>\s*\{\s*const animate = pendingManageHashAnimate;\s*pendingManageHashAnimate = false;\s*syncManageLocation\(true,\s*animate\);\s*\}\);/);
  assert.match(mainSource, /if \(animate\) returnHome\(\);\s*else goHomeInstant\(\);/);
  assert.match(mainSource, /function goHomeInstant\(\):\s*void\s*\{[\s\S]*?refs\.layout\.dataset\.noTransition = "1";[\s\S]*?goHome\(\);[\s\S]*?void refs\.layout\.offsetWidth;[\s\S]*?delete refs\.layout\.dataset\.noTransition;/);

  const mobileScrollRule = style.match(/\.col-body,\s*\.conv-scroll,\s*:root \.coco-chat-scroll,\s*:root \.coco-report-scroll,\s*\.manage-body,\s*\.devices-body,\s*\.sheet-body\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(mobileScrollRule, /overflow-x:\s*hidden;/);
});
