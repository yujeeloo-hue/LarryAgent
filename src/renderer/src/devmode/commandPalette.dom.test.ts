import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";
import type { editor } from "monaco-editor";

const { window, document } = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, { window, document });

let CommandPaletteController: typeof import("./CommandPaletteController.js").CommandPaletteController;
test.before(async () => {
  const loader = Module as unknown as { _load: (request: string, ...args: unknown[]) => unknown };
  const load = loader._load;
  loader._load = function (request, ...args) {
    if (request.endsWith(".css")) return {};
    return load.call(this, request, ...args);
  };
  try {
    ({ CommandPaletteController } = await import("./CommandPaletteController.js"));
  } finally {
    loader._load = load;
  }
});

test("the app command palette filters and runs commands in the originating editor", () => {
  const palette = new CommandPaletteController();
  const events: string[] = [];
  let onModelChange: (() => void) | undefined;
  const action = (id: string, label: string): editor.IEditorAction => ({
    id,
    label,
    alias: label,
    metadata: undefined,
    isSupported: () => true,
    run: async () => { events.push(id); },
  });
  const source = {
    getSupportedActions: () => [
      action("editor.action.quickCommand", "Command Palette"),
      action("format", "Format Document"),
      action("comment", "Toggle Line Comment"),
    ],
    focus: () => { events.push("focus editor"); },
    onDidDispose: () => ({ dispose() {} }),
    onDidChangeModel: (callback: () => void) => {
      onModelChange = callback;
      return { dispose: () => { onModelChange = undefined; } };
    },
    _standaloneKeybindingService: {
      lookupKeybinding: (id: string) => id === "comment" ? { getLabel: () => "⌘/" } : undefined,
    },
  } as unknown as editor.ICodeEditor;
  palette.mount(document.body);
  const root = document.querySelector<HTMLElement>(".is-command-palette")!;
  const input = root.querySelector("input")!;
  const key = (key: string) => input.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true }), { key }));
  const selected = () => root.querySelector(".is-sel .devmode-quickopen-name")?.textContent;
  try {
    palette.open(source);
    assert.equal(root.hidden, false);
    assert.equal(root.querySelectorAll("[role=option]").length, 2);
    assert.equal(root.querySelector("[role=tablist]"), null);
    assert.equal(selected(), "Format Document");
    key("ArrowDown");
    assert.equal(selected(), "Toggle Line Comment");
    assert.equal(root.querySelector(".is-sel kbd")?.textContent, "⌘/");
    input.value = "fmt";
    input.dispatchEvent(new window.Event("input"));
    assert.equal(selected(), "Format Document");
    key("Enter");
    assert.equal(root.hidden, true);
    assert.deepEqual(events, ["focus editor", "format"]);
    palette.open(source);
    assert.equal(root.querySelector(".devmode-quickopen-label")?.textContent, "Recently Used");
    onModelChange?.();
    assert.equal(root.hidden, true);
    assert.deepEqual(events, ["focus editor", "format"]);
  } finally {
    palette.destroy();
  }
});
