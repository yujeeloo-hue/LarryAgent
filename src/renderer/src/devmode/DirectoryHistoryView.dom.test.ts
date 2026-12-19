import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";
import type { DirectoryHistoryBridge, DirectoryHistoryDiff } from "../../../shared/directoryHistory.js";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};

const { document, window } = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, { document, window });

let DirectoryHistoryView: typeof import("./DirectoryHistoryView.js").DirectoryHistoryView;
test.before(async () => {
  ({ DirectoryHistoryView } = await import("./DirectoryHistoryView.js"));
});

function patch(text: string, truncated = false): DirectoryHistoryDiff {
  return { hunks: [[{ kind: "add", text, oldLine: null, newLine: 1 }]], metadata: "", truncated };
}

test("title and diff controls follow the selected file even when an older preview resolves late", async () => {
  let resolveFirst!: (result: DirectoryHistoryDiff) => void;
  const firstDiff = new Promise<DirectoryHistoryDiff>((resolve) => { resolveFirst = resolve; });
  const requests: number[] = [];
  const bridge: DirectoryHistoryBridge = {
    detect: async () => "git",
    open: async () => {},
    info: async () => ({ directory: "/repo", kind: "git" }),
    page: async () => ({
      commits: [{ id: "0123456789abcdef", subject: "Update files", author: "Author", date: "2026-12-01T10:00:00Z" }],
      next: null,
    }),
    details: async () => ({
      message: "Update files\n\nRestore the selected file.",
      changes: [
        { path: "src/first.ts", status: "added" },
        { path: "src/second.ts", previousPath: "src/old.ts", status: "renamed" },
      ],
    }),
    diff: async (_revision, index) => {
      requests.push(index);
      return index === 0 ? firstDiff : patch("const current = true;", true);
    },
  };

  const view = new DirectoryHistoryView(bridge, null);
  document.body.append(view.root);
  await view.start();
  const title = view.root.querySelector<HTMLButtonElement>(".directory-history-title-toggle")!;
  const diff = view.root.querySelector<HTMLElement>(".directory-history-diff")!;
  assert.match(title.title, /src\/first\.ts/);
  assert.deepEqual(requests, [0]);

  title.click();
  assert.match(title.title, /01234567 · Update files/);
  view.root.querySelector<HTMLButtonElement>(".directory-history-files button:nth-child(2)")!.click();
  await Promise.resolve();
  title.click();
  assert.match(title.title, /src\/old\.ts → src\/second\.ts/);
  assert.equal(view.root.querySelector(".directory-history-message-body")?.textContent, "Restore the selected file.");
  assert.equal(view.root.querySelector<HTMLElement>(".directory-history-stats")?.hidden, true);

  const controls = view.root.querySelector('[role="group"][aria-label="Diff controls"]')!;
  assert.deepEqual(
    Array.from(controls.children).map((child) => child.className),
    ["workspace-changes-toolbar-btn", "tp-seg"],
  );
  const messageButton = controls.children[0] as HTMLButtonElement;
  assert.equal(messageButton.textContent, "Commit Message");
  assert.ok(messageButton.matches("button.workspace-changes-toolbar-btn"));
  const seg = controls.querySelector<HTMLElement>(".tp-seg")!;
  assert.equal(seg.getAttribute("role"), "group");
  assert.equal(seg.getAttribute("aria-label"), "Diff layout");
  const segButtons = Array.from(seg.querySelectorAll<HTMLButtonElement>(".tp-seg-btn"));
  assert.deepEqual(segButtons.map((button) => button.textContent), ["Unified", "Split"]);
  assert.deepEqual(segButtons.map((button) => button.dataset.mode), ["unified", "split"]);
  assert.ok(segButtons.every((button) => !button.matches(".workspace-changes-toolbar-btn")));
  const unified = segButtons[0]!;
  const split = segButtons[1]!;
  assert.equal(split.getAttribute("aria-pressed"), "true");
  assert.ok(split.classList.contains("is-on"));
  assert.equal(unified.getAttribute("aria-pressed"), "false");
  unified.click();
  assert.equal(unified.getAttribute("aria-pressed"), "true");
  assert.ok(unified.classList.contains("is-on"));
  assert.equal(split.getAttribute("aria-pressed"), "false");
  assert.equal(split.classList.contains("is-on"), false);
  assert.ok(diff.querySelector(".tool-file-diff"));
  assert.match(diff.textContent ?? "", /current/);
  assert.deepEqual(requests, [0, 1]);

  resolveFirst(patch("const stale = true;"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.doesNotMatch(diff.textContent ?? "", /stale/);
  assert.match(diff.textContent ?? "", /current/);
  view.root.remove();
});
