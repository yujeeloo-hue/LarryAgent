import Module from "node:module";
import { parseHTML } from "linkedom";
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SkillHistoryDetail, SkillHistoryRow } from "./SkillHistoryView.js";

const extensions = (Module as unknown as {
  _extensions: Record<string, (module: { exports: unknown }, path: string) => void>;
})._extensions;
extensions[".css"] = () => {};
extensions[".svg"] = (module) => { module.exports = ""; };
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document, window: dom.window, HTMLElement: dom.HTMLElement, Event: dom.window.Event,
});
let api: typeof import("./SkillHistoryView.js");
before(async () => { api = await import("./SkillHistoryView.js"); });

function rows(): SkillHistoryRow[] {
  return [
    { revision: 5, current: true, title: "Live", time: "12m ago", meta: "Current version" },
    { revision: 4, current: false, title: "Revision 4", time: "2h ago", meta: "Replaced by Agent" },
  ];
}

function detail(overrides: Partial<SkillHistoryDetail> = {}): SkillHistoryDetail {
  return {
    revision: 4, current: false, stats: { added: 12, removed: 3 }, reason: "Restructured workflow tests",
    fileCount: 2, diff: null, message: "", canRestore: true, ...overrides,
  };
}

describe("SkillHistoryView", () => {
  it("renders a two-pane layout with revision rows and a detail toolbar", () => {
    const view = new api.SkillHistoryView();
    view.setRows(rows(), 4);
    const items = view.root.querySelectorAll<HTMLElement>(".skill-history-row");
    assert.equal(items.length, 2);
    assert.equal(view.root.querySelector(".skill-history-count")?.textContent, "2");
    assert.equal(items[0]?.classList.contains("is-live"), true);
    assert.equal(items[1]?.getAttribute("aria-selected"), "true");
    assert.equal(items[1]?.classList.contains("is-selected"), true);
    assert.equal(items[1]?.querySelector(".skill-history-rev")?.textContent, "r4");
    assert.equal(items[1]?.querySelector(".skill-history-row-time")?.textContent, "2h ago");
    assert.equal(items[1]?.querySelector(".skill-history-row-meta")?.textContent, "Replaced by Agent");
    assert.equal(view.root.querySelectorAll(".skill-history-list-pane, .skill-history-detail-pane").length, 2);

    view.setDetail(detail());
    assert.equal(view.root.querySelector(".skill-history-rev-label")?.textContent, "r4");
    assert.equal(view.root.querySelector(".skill-history-file-name")?.textContent, "SKILL.md");
    assert.equal(view.root.querySelector(".skill-history-stats .ins")?.textContent, "+12");
    assert.equal(view.root.querySelector(".skill-history-stats .del")?.textContent, "−3");
    assert.equal(view.root.querySelector(".skill-history-note-text")?.textContent, "Restructured workflow tests");
    assert.equal(view.root.querySelector(".skill-history-note-files")?.textContent, "2 files");
    const restore = view.root.querySelector<HTMLButtonElement>(".skill-history-restore")!;
    assert.equal(restore.hidden, false);
    assert.equal(restore.disabled, false);
    assert.ok(restore.closest(".skill-history-toolbar"));
  });

  it("keeps the live revision free of stats, notes, and restore", () => {
    const view = new api.SkillHistoryView();
    view.setRows(rows(), 5);
    view.setDetail(detail({
      revision: 5, current: true, stats: null, reason: undefined, fileCount: undefined,
      message: "Pick an older revision to compare and restore it.", canRestore: false,
    }));
    assert.equal(view.root.querySelector<HTMLElement>(".skill-history-stats")?.hidden, true);
    assert.equal(view.root.querySelector<HTMLElement>(".skill-history-detail-note")?.hidden, true);
    assert.equal(view.root.querySelector<HTMLElement>(".skill-history-restore")?.hidden, true);
    assert.equal(view.root.querySelector(".skill-history-empty-title")?.textContent, "This is the live version");
    assert.equal(view.root.querySelector(".skill-history-empty-text")?.textContent, "Pick an older revision to compare and restore it.");
    assert.equal(view.root.querySelector(".skill-history-rev-label")?.textContent, "r5");
  });

  it("short-circuits unchanged rows and disables restore while busy", () => {
    const view = new api.SkillHistoryView();
    view.setRows(rows(), 4);
    const first = view.root.querySelector(".skill-history-row");
    view.setRows(rows(), 4);
    assert.equal(view.root.querySelector(".skill-history-row"), first);
    view.setRows(rows(), 5);
    const items = view.root.querySelectorAll(".skill-history-row");
    assert.notEqual(items[0], first);
    assert.equal(items[0]?.classList.contains("is-selected"), true);
    assert.equal(items[1]?.classList.contains("is-selected"), false);

    view.setDetail(detail());
    const restore = view.root.querySelector<HTMLButtonElement>(".skill-history-restore")!;
    view.setBusy(true);
    assert.equal(restore.disabled, true);
    assert.equal(view.root.getAttribute("aria-busy"), "true");
    view.setBusy(false);
    assert.equal(restore.disabled, false);
  });

  it("reports the close and select callbacks", () => {
    const view = new api.SkillHistoryView();
    const selected: number[] = [];
    let closed = 0;
    view.setOnSelect((revision) => selected.push(revision));
    view.setOnClose(() => { closed += 1; });
    view.setRows(rows(), 5);
    view.root.querySelectorAll<HTMLButtonElement>(".skill-history-row")[1]?.click();
    assert.deepEqual(selected, [4]);
    view.root.querySelector<HTMLButtonElement>(".skill-history-close")?.click();
    assert.equal(closed, 1);
  });
});
