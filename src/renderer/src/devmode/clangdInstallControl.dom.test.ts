import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { ClangdInstallControl } from "./ClangdInstallControl.js";
import { isDevModalOpen } from "./modalLayer.js";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, { document: dom.document, window: dom.window, Node: dom.Node });
let focused: unknown;
dom.HTMLElement.prototype.focus = function () { focused = this; };
Object.assign(dom.HTMLElement.prototype, { getBoundingClientRect: () => ({ top: 400, right: 700, bottom: 426, width: 26, height: 26 }) });
Object.assign(window, { innerWidth: 800, innerHeight: 600 });
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function harness(install: () => Promise<unknown> = async () => ({ ok: true, path: "/usr/bin/clangd" })) {
  const calls: number[] = [];
  const installed: string[] = [];
  const errors: string[] = [];
  Object.assign(window, { jellybot: { clangdInstallLatest: async () => {
    calls.push(calls.length);
    return install();
  } } });
  const control = new ClangdInstallControl({
    onInstalled: root => installed.push(root),
    onError: message => errors.push(message),
  });
  document.body.append(control.button);
  return {
    control,
    calls,
    installed,
    errors,
    dialog: () => document.querySelector<HTMLElement>(".devmode-clangd-install-popover"),
  };
}

test("the button only appears for a C++ workspace whose clangd is missing", () => {
  const h = harness();
  try {
    h.control.update("/Game", false);
    assert.equal(h.control.button.hidden, true);
    h.control.update(null, true);
    assert.equal(h.control.button.hidden, true);
    h.control.update("/Game", true);
    assert.equal(h.control.button.hidden, false);
    assert.equal(h.control.button.getAttribute("aria-label"), "Install clangd");
  } finally { h.control.destroy(); }
});

test("cancel and Escape dismiss the confirmation without installing", () => {
  const h = harness();
  try {
    h.control.update("/Game", true);
    h.control.button.click();
    assert.equal(h.dialog()?.getAttribute("aria-label"), "Install clangd?");
    assert.match(h.dialog()?.textContent ?? "", /C\+\+ navigation.*LLVM/);
    assert.equal(isDevModalOpen(), true);
    assert.equal((focused as HTMLElement).textContent, "Cancel");
    h.dialog()!.querySelector<HTMLButtonElement>("button")!.click();
    assert.equal(h.dialog(), null);
    h.control.button.click();
    window.dispatchEvent(Object.assign(new dom.window.Event("keydown"), { key: "Escape" }));
    assert.equal(h.dialog(), null);
    assert.equal(isDevModalOpen(), false);
    assert.deepEqual(h.calls, []);
  } finally { h.control.destroy(); }
});

test("confirming installs once, then hides and hands the tool back to the editor", async () => {
  let finish!: (value: unknown) => void;
  const h = harness(() => new Promise(resolve => { finish = resolve; }));
  try {
    h.control.update("/Game", true);
    h.control.button.click();
    h.dialog()!.querySelector<HTMLButtonElement>(".action-primary")!.click();
    assert.equal(h.dialog(), null);
    assert.equal(h.control.button.disabled, true);
    assert.equal(h.control.button.getAttribute("aria-busy"), "true");
    h.control.button.click();
    assert.equal(h.calls.length, 1, "a second click must not start another install");
    finish({ ok: true, path: "/usr/bin/clangd" });
    await settle();
    assert.deepEqual(h.installed, ["/Game"]);
    assert.equal(h.control.button.hidden, true);
    assert.equal(h.control.button.disabled, false);
  } finally { h.control.destroy(); }
});

test("a failed install keeps the button and reports the reason", async () => {
  const h = harness(async () => ({ ok: false, message: "winget is not available" }));
  try {
    h.control.update("/Game", true);
    h.control.button.click();
    h.dialog()!.querySelector<HTMLButtonElement>(".action-primary")!.click();
    await settle();
    assert.deepEqual(h.errors, ["winget is not available"]);
    assert.deepEqual(h.installed, []);
    assert.equal(h.control.button.hidden, false);
    assert.equal(h.control.button.disabled, false);
  } finally { h.control.destroy(); }
});
