import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
});

type FakeDialog = HTMLElement & {
  returnValue: string;
  showModal(): void;
  close(value?: string): void;
};

const dialogs: FakeDialog[] = [];
const originalCreateElement = dom.document.createElement.bind(dom.document);
Object.assign(dom.document, {
  createElement(tag: string, options?: unknown) {
    const el = originalCreateElement(tag, options as never) as FakeDialog;
    if (tag === "dialog") {
      el.returnValue = "";
      el.showModal = () => {};
      el.close = (value = "") => {
        el.returnValue = value;
        el.dispatchEvent(new dom.window.Event("close"));
      };
      dialogs.push(el);
    }
    return el;
  },
});

let showAlert: typeof import("./messageDialogs.js").showAlert;
let showConfirm: typeof import("./messageDialogs.js").showConfirm;
let showTurnRevertConflictDialog: typeof import("../screens/conversation/cards/turnRevertConflictDialog.js").showTurnRevertConflictDialog;

test.before(async () => {
  ({ showAlert, showConfirm } = await import("./messageDialogs.js"));
  ({ showTurnRevertConflictDialog } = await import(
    "../screens/conversation/cards/turnRevertConflictDialog.js"
  ));
});

async function nextDialog(): Promise<FakeDialog> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  const dialog = dialogs.at(-1);
  assert.ok(dialog, "expected dialog element");
  return dialog;
}

function assertValidPanelIcon(dialog: HTMLElement, expectedTone: string, expectedIcon: string): void {
  assert.equal(dialog.dataset.tone, expectedTone);
  const icon = dialog.querySelector(".message-panel-icon") as HTMLElement | null;
  assert.ok(icon, "expected .message-panel-icon element");
  const artwork = icon.style.getPropertyValue("--panel-artwork");
  const match = artwork.match(/^url\("data:image\/svg\+xml,([^"]+)"\)$/);
  assert.ok(match, `expected properly quoted CSS url() for --panel-artwork, got: ${artwork}`);
  const svg = decodeURIComponent(match[1]!);
  assert.match(svg, /^<svg\b[\s\S]*<\/svg>$/, "decoded SVG must be complete without trailing tokens");
  assert.match(
    svg,
    new RegExp(`data-functional-icon="${expectedIcon}"`),
    `expected functional icon ${expectedIcon}`,
  );
}

test("showConfirm sets valid quoted SVG mask artwork for every confirm tone", async () => {
  const cases = [
    {
      options: { title: "Remove skill", confirmLabel: "Remove", destructive: true },
      tone: "danger",
      icon: "Trash2",
    },
    {
      options: { title: "Discard changes", confirmLabel: "Discard", destructive: true, tone: "warning" as const },
      tone: "warning",
      icon: "TriangleAlert",
    },
    {
      options: { title: "Restore revision", confirmLabel: "Restore" },
      tone: "info",
      icon: "CircleHelp",
    },
  ];

  for (const item of cases) {
    dialogs.length = 0;
    const pending = showConfirm("Are you sure?", item.options);
    const dialog = await nextDialog();
    assertValidPanelIcon(dialog, item.tone, item.icon);
    dialog.close("cancel");
    assert.equal(await pending, false);
  }
});

test("showAlert sets valid quoted SVG mask artwork for every alert kind", async () => {
  const cases = [
    { type: "info" as const, tone: "info", icon: "CircleCheck" },
    { type: "warning" as const, tone: "warning", icon: "TriangleAlert" },
    { type: "error" as const, tone: "danger", icon: "CircleX" },
  ];

  for (const item of cases) {
    dialogs.length = 0;
    const pending = showAlert("Notice body", { type: item.type });
    const dialog = await nextDialog();
    assertValidPanelIcon(dialog, item.tone, item.icon);
    dialog.close("confirm");
    await pending;
  }
});

test("showTurnRevertConflictDialog sets valid quoted SVG mask artwork", async () => {
  dialogs.length = 0;
  const pending = showTurnRevertConflictDialog({
    conflicts: [
      {
        pathKey: "/repo/a.ts",
        displayPath: "/repo/a.ts",
        relativePath: "a.ts",
        reason: "modified",
      },
    ],
    cleanCount: 0,
  });
  const dialog = await nextDialog();
  assertValidPanelIcon(dialog, "warning", "TriangleAlert");
  dialog.close("cancel");
  assert.equal(await pending, "cancel");
});
