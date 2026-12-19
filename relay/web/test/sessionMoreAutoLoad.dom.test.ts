import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import test from "node:test";
import assert from "node:assert/strict";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
});

const { observeSessionMoreAutoLoad } = await import("../src/sessionMoreAutoLoad.js");

type ObserverCall = {
  callback: IntersectionObserverCallback;
  options: IntersectionObserverInit | undefined;
  observed: Element[];
  disconnected: boolean;
};

const globals = globalThis as { IntersectionObserver?: unknown };

function installFakeObserver(t: { after: (fn: () => void) => void }): ObserverCall[] {
  const calls: ObserverCall[] = [];
  const previous = globals.IntersectionObserver;
  class Fake {
    private readonly call: ObserverCall;
    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      this.call = { callback, options, observed: [], disconnected: false };
      calls.push(this.call);
    }
    observe(target: Element): void { this.call.observed.push(target); }
    unobserve(): void { /* not used */ }
    disconnect(): void { this.call.disconnected = true; }
    takeRecords(): IntersectionObserverEntry[] { return []; }
  }
  globals.IntersectionObserver = Fake;
  t.after(() => {
    if (previous === undefined) delete globals.IntersectionObserver;
    else globals.IntersectionObserver = previous;
  });
  return calls;
}

function footer(state: string, workspaceId: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = "session-show-more";
  button.dataset.state = state;
  button.dataset.workspaceId = workspaceId;
  return button;
}

const entry = (target: Element, isIntersecting: boolean) =>
  ({ target, isIntersecting }) as unknown as IntersectionObserverEntry;

test("arms only the idle footers against the session scroller", (t) => {
  const calls = installFakeObserver(t);
  const scroller = document.createElement("div");
  const idle = footer("more", "w1");
  const loading = footer("loading", "w2");
  const failed = footer("retry", "w3");
  scroller.append(idle, loading, failed);
  const loaded: string[] = [];

  observeSessionMoreAutoLoad({
    scroller,
    buttons: scroller.querySelectorAll<HTMLButtonElement>("button"),
    load: (workspaceId) => loaded.push(workspaceId),
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.options?.root, scroller, "the list scroller is the root, not the viewport");
  assert.equal(calls[0]!.options?.rootMargin, "0px");
  assert.deepEqual(calls[0]!.observed, [idle], "loading / failed footers must never auto-trigger");
  assert.deepEqual(loaded, []);
});

test("an idle footer entering the scroller loads its workspace; leaving it does nothing", (t) => {
  const calls = installFakeObserver(t);
  const scroller = document.createElement("div");
  const idle = footer("more", "w1");
  scroller.append(idle);
  const loaded: string[] = [];
  observeSessionMoreAutoLoad({
    scroller,
    buttons: scroller.querySelectorAll<HTMLButtonElement>("button"),
    load: (workspaceId) => loaded.push(workspaceId),
  });

  calls[0]!.callback([entry(idle, false)], {} as IntersectionObserver);
  assert.deepEqual(loaded, []);
  calls[0]!.callback([entry(idle, true)], {} as IntersectionObserver);
  assert.deepEqual(loaded, ["w1"]);
});

test("a footer that started loading or failed is ignored even while it intersects", (t) => {
  const calls = installFakeObserver(t);
  const scroller = document.createElement("div");
  const idle = footer("more", "w1");
  scroller.append(idle);
  const loaded: string[] = [];
  observeSessionMoreAutoLoad({
    scroller,
    buttons: scroller.querySelectorAll<HTMLButtonElement>("button"),
    load: (workspaceId) => loaded.push(workspaceId),
  });

  idle.dataset.state = "loading";
  calls[0]!.callback([entry(idle, true)], {} as IntersectionObserver);
  assert.deepEqual(loaded, [], "no duplicate request while a page is in flight");

  idle.dataset.state = "retry";
  calls[0]!.callback([entry(idle, true)], {} as IntersectionObserver);
  assert.deepEqual(loaded, [], "a failed footer waits for a tap instead of retrying itself");

  idle.dataset.state = "more";
  calls[0]!.callback([entry(idle, true)], {} as IntersectionObserver);
  assert.deepEqual(loaded, ["w1"]);
});

test("the disposer disconnects, and a missing scroller or IntersectionObserver stays inert", (t) => {
  const calls = installFakeObserver(t);
  const scroller = document.createElement("div");
  const idle = footer("more", "w1");
  scroller.append(idle);
  const explode = () => { throw new Error("must not load"); };

  const dispose = observeSessionMoreAutoLoad({
    scroller,
    buttons: scroller.querySelectorAll<HTMLButtonElement>("button"),
    load: explode,
  });
  dispose();
  assert.equal(calls[0]!.disconnected, true);

  observeSessionMoreAutoLoad({ scroller: null, buttons: [idle], load: explode })();
  assert.equal(calls.length, 1, "no observer without a scroller");

  const saved = globals.IntersectionObserver;
  delete globals.IntersectionObserver;
  try {
    observeSessionMoreAutoLoad({ scroller, buttons: [idle], load: explode })();
  } finally {
    globals.IntersectionObserver = saved;
  }
  assert.equal(calls.length, 1, "no observer without IntersectionObserver support");
});

test("main.ts re-arms the sentinel on every session column repaint and on viewport changes", () => {
  const src = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  assert.match(src, /import \{ observeSessionMoreAutoLoad \} from "\.\/sessionMoreAutoLoad\.js";/);

  const armStart = src.indexOf("function armSessionMoreAutoLoad(): void {");
  const armEnd = src.indexOf("function renderDeviceSessionLists(");
  assert.ok(armStart > 0 && armEnd > armStart, "the arming helper sits next to the session column renderer");
  const arm = src.slice(armStart, armEnd);
  assert.match(arm, /if \(!isMobileViewport\(\)\) return;/, "desktop keeps the manual button");
  assert.match(arm, /observeSessionMoreAutoLoad\(\{/);
  assert.match(arm, /void showMoreDeviceSessions\(deviceId, workspaceId\);/);

  const repaintStart = src.indexOf("if (sig !== sessionColumnSig) {");
  const repaintEnd = src.indexOf("renderMobileHome();", repaintStart);
  assert.ok(repaintStart > 0 && repaintEnd > repaintStart);
  assert.match(
    src.slice(repaintStart, repaintEnd),
    /armSessionMoreAutoLoad\(\);/,
    "every repaint replaces the footer nodes, so it has to re-arm them",
  );

  const listenerStart = src.indexOf('mobileMedia?.addEventListener("change"');
  const listenerEnd = src.indexOf("function isMobileViewport", listenerStart);
  assert.ok(listenerStart > 0 && listenerEnd > listenerStart);
  assert.match(src.slice(listenerStart, listenerEnd), /armSessionMoreAutoLoad\(\);/);
});
