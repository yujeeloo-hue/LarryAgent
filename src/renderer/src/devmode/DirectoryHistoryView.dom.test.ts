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
  const buttons = Array.from(controls.children);
  assert.deepEqual(buttons.map((button) => button.textContent), ["Commit Message", "Split", "Unified"]);
  assert.ok(buttons.every((button) => button.matches("button.workspace-changes-toolbar-btn")));
  const unified = buttons[2] as HTMLButtonElement;
  unified.click();
  assert.equal(unified.getAttribute("aria-pressed"), "true");
  assert.ok(diff.querySelector(".tool-file-diff"));
  assert.match(diff.textContent ?? "", /current/);
  assert.deepEqual(requests, [0, 1]);

  resolveFirst(patch("const stale = true;"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.doesNotMatch(diff.textContent ?? "", /stale/);
  assert.match(diff.textContent ?? "", /current/);
  view.root.remove();
});
