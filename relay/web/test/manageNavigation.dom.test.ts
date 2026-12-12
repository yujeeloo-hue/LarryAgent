import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";

const { document, window } = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { document, window });
const { createManageNavigation, managePageHash, parentManagePage, readManagePage } =
  await import("../src/manageNavigation.js");

function mount() {
  const root = document.createElement("section");
  const pages: string[] = [];
  const view = createManageNavigation(root, {
    connection: document.createElement("span"),
    onBack: () => {},
    onRefresh: () => {},
    onNavigate: (page) => pages.push(page),
  });
  const nav = root.querySelector<HTMLElement>(".manage-navigation")!;
  const visible = () => [...root.querySelectorAll(".manage-body:not([hidden])")].map((panel) => panel.id);
  const selected = () => nav.querySelector("[aria-current=page]")?.getAttribute("href");
  return { root, nav, view, pages, visible, selected };
}

test("desktop shows one panel with the approved groups and a link for every manage section", () => {
  const { root, nav, view, pages, visible, selected } = mount();
  view.setPage("directory", false, false);
  assert.deepEqual(visible(), ["manage-providers"]);
  assert.equal(nav.hidden, false);
  assert.equal(selected(), "#manage/providers");
  assert.deepEqual([...nav.querySelectorAll(".side-label")].map((label) => label.textContent), ["Resources", "Access", "Relay"]);
  assert.equal(nav.querySelectorAll("a").length, 14);
  assert.equal(nav.querySelectorAll("a > svg.workspace-artwork").length, 10);
  assert.ok(nav.querySelector("a[href='#manage/decision'] > svg[data-relay-card-icon=decision]"), "Decision Model Hub uses the decision symbol");
  assert.match(nav.querySelector("a[href='#manage/decision']")?.textContent ?? "", /Decision Model Hub/);
  assert.ok(nav.querySelector("a[href='#manage/imagegen'] > svg[data-relay-card-icon=imagegen]"), "Image Gen Hub uses the imagegen symbol");
  assert.match(nav.querySelector("a[href='#manage/imagegen']")?.textContent ?? "", /Image Gen Hub/);
  assert.ok(nav.querySelector("a[href='#manage/keys'] > svg[data-relay-card-icon=keys]"));
  assert.ok(nav.querySelector("a[href='#manage/s3'] > svg[data-relay-card-icon=storage]"), "S3 Storage uses the storage symbol");
  assert.match(nav.querySelector("a[href='#manage/s3']")?.textContent ?? "", /S3 Storage/);
  nav.querySelector<HTMLAnchorElement>("a[href='#manage/keys']")!.click();
  assert.deepEqual(pages, ["keys"]);

  const input = document.createElement("input");
  input.value = "Draft";
  view.panel("account").append(input);
  view.setPage("account", false, false);
  view.setPage("audit", false, false);
  assert.deepEqual(visible(), ["manage-audit"]);
  assert.equal(selected(), "#manage/audit");
  view.setPage("account", false, false);
  assert.equal(view.panel("account").firstChild, input);
  assert.equal(input.value, "Draft");
  assert.equal(root.querySelectorAll(".view-head").length, 1);
});

test("phone Memory opens once and returns to the original directory scroll position", () => {
  const { root, nav, view, visible, selected } = mount();
  view.setPage("directory", true, false);
  assert.deepEqual(visible(), []);
  nav.scrollTop = 160;
  view.setPage("memory", true, false);
  assert.equal(nav.hidden, true);
  assert.deepEqual(visible(), ["manage-memory"]);
  assert.equal(selected(), "#manage/memory");
  assert.equal(root.querySelector("#manage-memory-overview"), null);
  assert.equal(root.querySelector(".m-back")?.getAttribute("aria-label"), "Back to Manage sections");
  view.setPage("directory", true, false);
  assert.equal(nav.hidden, false);
  assert.equal(nav.scrollTop, 160);
  assert.deepEqual(visible(), []);
});

test("phone navigation slides in and back, and cleans up an interrupted transition", async (t) => {
  const { root, nav, view, visible } = mount();
  const memory = view.panel("memory");
  const matchMedia = window.matchMedia;
  window.matchMedia = () => ({ matches: true }) as MediaQueryList;
  t.after(() => { window.matchMedia = matchMedia; });
  const runs: { pane: HTMLElement; frames: Keyframe[]; finish: () => void }[] = [];
  for (const pane of [nav, memory]) {
    pane.animate = (frames) => {
      let finish = () => {};
      const finished = new Promise<void>((resolve) => { finish = resolve; });
      runs.push({ pane, frames: frames as Keyframe[], finish });
      return { finished, cancel: finish } as unknown as Animation;
    };
  }
  view.setPage("directory", true, false);
  nav.scrollTop = 160;
  view.setPage("memory", true, true, true);
  assert.equal(nav.inert, true);
  assert.equal(nav.hidden, false);
  assert.equal(runs[0]?.pane, memory);
  assert.deepEqual(runs[0]?.frames.map(frame => frame.transform), ["translateX(100%)", "translateX(0)"]);

  view.setPage("directory", true, true, true);
  assert.equal(nav.inert, false);
  assert.equal(nav.scrollTop, 160);
  assert.equal(memory.inert, true);
  assert.equal(runs[2]?.pane, memory);
  assert.deepEqual(runs[2]?.frames.map(frame => frame.transform), ["translateX(0)", "translateX(100%)"]);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.ok(root.querySelector(".manage-navigation-layout.is-transitioning"), "the canceled push cannot reset the pop");
  runs.slice(2).forEach(run => run.finish());
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(memory.inert, false);
  assert.deepEqual(visible(), []);
  assert.equal(root.querySelector(".is-transitioning, .manage-page-front"), null);
});

test("each route round-trips and returns to the correct parent", () => {
  const { nav } = mount();
  for (const link of nav.querySelectorAll("a")) {
    const hash = link.getAttribute("href")!;
    const page = readManagePage(hash);
    assert.ok(page && page !== "directory");
    assert.equal(managePageHash(page), hash);
    assert.equal(parentManagePage(page, true), "directory");
    assert.equal(parentManagePage(page, false), null);
  }
  assert.equal(readManagePage("#manage"), "directory");
  assert.equal(readManagePage("#manage/unknown"), null);
  assert.equal(readManagePage("#manage/memory/overview"), "memory");
});

test("the phone page title names the open section and the directory keeps Manage", () => {
  const { root, view } = mount();
  const title = () => root.querySelector(".view-head h1")?.textContent;
  assert.equal(title(), "Manage");

  view.setPage("directory", true, false);
  assert.equal(title(), "Manage");

  view.setPage("audit", true, false);
  assert.equal(title(), "Audit Log");
  view.setPage("prompts", true, false);
  assert.equal(title(), "Remote Prompts");
  view.setPage("providers", true, false);
  assert.equal(title(), "LLM Provider Hub");

  view.setPage("directory", true, false);
  assert.equal(title(), "Manage");

  view.setPage("audit", false, false);
  assert.equal(title(), "Manage", "the desktop page stays Manage above the section nav");
});

test("the list sections fill the panel height instead of a fixed cap", () => {
  const { root } = mount();
  const fill = [...root.querySelectorAll(".manage-body[data-list-fill]")].map((panel) => panel.id);
  assert.deepEqual(fill.sort(), ["manage-audit", "manage-prompts"]);
});
