import assert from "node:assert/strict";
import Module from "node:module";
import { before, test } from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("?raw")) return "";
  if (request.includes("?url")) return request.slice(0, request.indexOf("?url"));
  return originalLoad.call(this, request, parent, isMain);
};
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  Event: dom.window.Event,
  requestAnimationFrame: () => 0,
});
Object.assign(dom.window, { jellybot: { onRemoteStatus: () => () => {} } });
let SettingView: typeof import("./SettingView.js").SettingView;
let snapFontScale: typeof import("./SettingView.js").snapFontScale;
before(async () => {
  ({ SettingView, snapFontScale } = await import("./SettingView.js"));
});

test("appearance card carries the two text-size dropdowns", () => {
  const view = new SettingView();
  const card = view.root.querySelector('[data-card="appearance"]')!;
  assert.ok(card.querySelector(".setting-accent"), "accent picker present");
  assert.equal(card.querySelectorAll(".setting-field-row-2").length, 2);
  assert.ok(view.uiFontScaleSelect.el.closest("[data-card='appearance']"));
  assert.ok(view.chatFontScaleSelect.el.closest("[data-card='appearance']"));
  assert.deepEqual(
    Array.from(view.uiFontScaleSelect.el.querySelectorAll(".app-dropdown-option")).map(
      (row) => row.getAttribute("aria-selected"),
    ),
    ["false", "true", "false", "false"],
  );
  assert.equal(
    view.chatFontScaleSelect.el.querySelectorAll(".app-dropdown-option").length,
    5,
  );
});

test("getAppearanceValues returns numeric scales", () => {
  const view = new SettingView();
  assert.deepEqual(
    view.getAppearanceValues(),
    { themeId: "dark", uiLanguage: "en", accentColor: "auto", uiFontScale: 1, chatFontScale: 1 },
  );
  view.uiFontScaleSelect.value = "1.15";
  view.chatFontScaleSelect.value = "1.25";
  const values = view.getAppearanceValues();
  assert.equal(values.uiFontScale, 1.15);
  assert.equal(values.chatFontScale, 1.25);
});

test("snapFontScale maps persisted numbers to the nearest preset", () => {
  const options = [
    { value: "0.9" },
    { value: "1" },
    { value: "1.1" },
    { value: "1.25" },
    { value: "1.5" },
  ];
  assert.equal(snapFontScale(1, options), "1");
  assert.equal(snapFontScale(1.25, options), "1.25");
  assert.equal(snapFontScale(1.12, options), "1.1");
  assert.equal(snapFontScale(1.19, options), "1.25");
  assert.equal(snapFontScale(Number.NaN, options), "0.9");
  assert.equal(snapFontScale(99, options), "1.5");
});

test("sidebar navigation card toggles visibility, guards the last visible item, supports drag reorder, and resets", () => {
  const view = new SettingView("appearance");
  const card = view.sidebarNavCard;
  const changes: Array<{ order: string[]; hidden: string[] }> = [];
  card.onChange = (next) => changes.push(next);

  const rowIds = (): string[] =>
    Array.from(card.listEl.querySelectorAll<HTMLElement>(".setting-nav-row")).map(
      (row) => row.dataset.navId!,
    );

  assert.deepEqual(rowIds(), ["new-task", "loop", "tools", "skills", "graphs"]);
  assert.equal(card.resetButton.hidden, true);
  assert.equal(card.card.querySelector(".setting-card-desc"), null);

  // Toggle "graphs" off
  const graphsToggle = card.listEl.querySelector<HTMLInputElement>(
    '.setting-nav-row[data-nav-id="graphs"] input.setting-toggle',
  )!;
  graphsToggle.checked = false;
  graphsToggle.dispatchEvent(new dom.window.Event("change"));
  assert.deepEqual(card.getValue().hidden, ["graphs"]);
  assert.equal(card.resetButton.hidden, false);
  assert.equal(
    card.listEl.querySelector('.setting-nav-row[data-nav-id="graphs"]')!.classList.contains("is-hidden-item"),
    true,
  );
  assert.equal(changes.length, 1);

  // Hide 3 more so only 1 remains visible — last visible switch must disable
  card.setValue({
    order: ["new-task", "loop", "tools", "skills", "graphs"],
    hidden: ["loop", "tools", "skills", "graphs"],
  });
  const onlyVisibleToggle = card.listEl.querySelector<HTMLInputElement>(
    '.setting-nav-row[data-nav-id="new-task"] input.setting-toggle',
  )!;
  assert.equal(onlyVisibleToggle.checked, true);
  assert.equal(onlyVisibleToggle.disabled, true);

  // Reset restores defaults
  card.resetButton.dispatchEvent(new dom.window.Event("click"));
  assert.deepEqual(card.getValue(), {
    order: ["new-task", "loop", "tools", "skills", "graphs"],
    hidden: [],
  });
  assert.equal(card.resetButton.hidden, true);

  // Pointer drag "skills" (index 3) above "loop" (index 1)
  const rows = Array.from(card.listEl.querySelectorAll<HTMLElement>(".setting-nav-row"));
  rows.forEach((row, index) => {
    row.getBoundingClientRect = () =>
      ({
        left: 0,
        top: index * 42,
        width: 320,
        height: 38,
        right: 320,
        bottom: index * 42 + 38,
        x: 0,
        y: index * 42,
        toJSON: () => ({}),
      }) as DOMRect;
  });

  const makePointerEvent = (type: string, clientY: number): Event => {
    const evt = new dom.window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(evt, "button", { value: 0 });
    Object.defineProperty(evt, "pointerId", { value: 7 });
    Object.defineProperty(evt, "clientY", { value: clientY });
    return evt;
  };

  const skillsRow = rows[3]!;
  skillsRow.dispatchEvent(makePointerEvent("pointerdown", 3 * 42 + 19));
  card.listEl.dispatchEvent(makePointerEvent("pointermove", 1 * 42 + 10));
  card.listEl.dispatchEvent(makePointerEvent("pointerup", 1 * 42 + 10));

  assert.deepEqual(rowIds(), ["new-task", "skills", "loop", "tools", "graphs"]);
  assert.deepEqual(card.getValue().order, ["new-task", "skills", "loop", "tools", "graphs"]);
  assert.equal(card.resetButton.hidden, false);
});
