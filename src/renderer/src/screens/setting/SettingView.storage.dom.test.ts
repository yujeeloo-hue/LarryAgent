import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { dirname, resolve } from "node:path";
import { before, test } from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request: string, parent: NodeModule | undefined, isMain: boolean) {
  if (request.includes(".svg?raw")) {
    const filePath = request.slice(0, request.indexOf("?raw"));
    const resolved = parent?.filename ? resolve(dirname(parent.filename), filePath) : filePath;
    return readFileSync(resolved, "utf8");
  }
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
before(async () => {
  ({ SettingView } = await import("./SettingView.js"));
});

const MB = 1024 * 1024;

function storageCard(view: InstanceType<typeof SettingView>): HTMLElement {
  return view.root.querySelector<HTMLElement>('[data-card="storage"]')!;
}

test("Storage card renders a single ratio bar and a legend with per-category data", () => {
  const view = new SettingView("data");
  const card = storageCard(view);
  const bar = card.querySelector<HTMLElement>(".setting-storage-bar")!;
  const legend = card.querySelector<HTMLElement>(".setting-storage-legend")!;

  assert.equal(bar.getAttribute("aria-hidden"), "true");
  assert.equal(card.querySelector<HTMLElement>(".setting-storage-total")!.firstElementChild?.textContent, "Total");
  assert.equal(card.querySelector<HTMLElement>(".setting-storage-total-value")!.textContent, "—");

  const segments = Array.from(bar.children) as HTMLElement[];
  assert.equal(segments.length, 4);
  assert.deepEqual(
    segments.map((segment) => segment.className),
    ["setting-storage-segment", "setting-storage-segment", "setting-storage-segment", "setting-storage-segment"],
  );

  const rows = Array.from(legend.children) as HTMLElement[];
  assert.equal(rows.length, 4);
  assert.deepEqual(
    rows.map((row) => row.tagName.toLowerCase()),
    ["li", "li", "li", "li"],
  );
  assert.deepEqual(
    rows.map((row) => row.querySelector(".setting-storage-label")!.textContent),
    ["Logs", "Caches", "Backups", "Temp"],
  );
  for (const row of rows) {
    assert.deepEqual(
      Array.from(row.children).map((child) => child.className),
      [
        "setting-storage-swatch",
        "setting-storage-label",
        "setting-storage-files",
        "setting-storage-size",
        "setting-storage-share",
      ],
    );
    assert.equal(row.querySelector(".setting-storage-files")!.textContent, "—");
    assert.equal(row.querySelector(".setting-storage-size")!.textContent, "—");
    assert.equal(row.querySelector(".setting-storage-share")!.textContent, "—");
  }
});

test("Storage usage splits the bar across the ramp and keeps the shares at 100%", () => {
  const view = new SettingView("data");
  const card = storageCard(view);
  view.setStorageUsage({
    logs: { bytes: 296 * MB, files: 214 },
    caches: { bytes: 812 * MB, files: 1842 },
    backup: { bytes: 318 * MB, files: 6 },
    tmp: { bytes: 141 * MB, files: 47 },
    totalBytes: 1567 * MB,
  });

  const total = card.querySelector<HTMLElement>(".setting-storage-total-value")!.textContent;
  assert.equal(total, "1.53 GB");

  const segments = Array.from(card.querySelectorAll<HTMLElement>(".setting-storage-segment"));
  assert.deepEqual(
    segments.map((segment) => segment.style.flexGrow),
    ["310378496", "851443712", "333447168", "147849216"],
  );
  assert.deepEqual(
    segments.map((segment) => segment.style.getPropertyValue("--setting-storage-shift")),
    ["0", String(-296 / 1567), String(-1108 / 1567), String(-1426 / 1567)],
  );
  assert.deepEqual(
    segments.map((segment) => segment.style.display),
    ["", "", "", ""],
  );

  const rows = Array.from(card.querySelectorAll<HTMLElement>(".setting-storage-item"));
  assert.deepEqual(
    rows.map((row) => row.querySelector(".setting-storage-files")!.textContent),
    ["214 files", "1,842 files", "6 files", "47 files"],
  );
  assert.deepEqual(
    rows.map((row) => row.querySelector(".setting-storage-size")!.textContent),
    ["296 MB", "812 MB", "318 MB", "141 MB"],
  );
  const shares = rows.map((row) => Number(row.querySelector(".setting-storage-share")!.textContent!.replace("%", "")));
  assert.deepEqual(shares, [19, 52, 20, 9]);
  assert.equal(shares.reduce((sum, share) => sum + share, 0), 100);

  const swatchColors = rows.map((row) =>
    row.querySelector<HTMLElement>(".setting-storage-swatch")!.style.getPropertyValue("--setting-storage-color"),
  );
  const rampColor = (midpoint: number): string =>
    `color-mix(in oklab, var(--usage-bar-end) ${(midpoint * 100).toFixed(1)}%, var(--usage-bar-start))`;
  assert.deepEqual(swatchColors, [
    rampColor(148 / 1567),
    rampColor(702 / 1567),
    rampColor(1267 / 1567),
    rampColor(1496.5 / 1567),
  ]);
});

test("Storage usage hides the segment of an empty category and falls back to a zero total", () => {
  const view = new SettingView("data");
  const card = storageCard(view);
  view.setStorageUsage({
    logs: { bytes: 0, files: 0 },
    caches: { bytes: 512 * MB, files: 12 },
    backup: { bytes: 0, files: 0 },
    tmp: { bytes: 0, files: 0 },
    totalBytes: 512 * MB,
  });

  const segments = Array.from(card.querySelectorAll<HTMLElement>(".setting-storage-segment"));
  assert.deepEqual(
    segments.map((segment) => segment.style.display),
    ["none", "", "none", "none"],
  );
  const rows = Array.from(card.querySelectorAll<HTMLElement>(".setting-storage-item"));
  assert.deepEqual(
    rows.map((row) => row.querySelector(".setting-storage-share")!.textContent),
    ["0%", "100%", "0%", "0%"],
  );

  view.setStorageUsage(null);
  assert.equal(card.querySelector<HTMLElement>(".setting-storage-total-value")!.textContent, "—");
  assert.deepEqual(
    Array.from(card.querySelectorAll<HTMLElement>(".setting-storage-item")).map(
      (row) => row.querySelector(".setting-storage-size")!.textContent,
    ),
    ["—", "—", "—", "—"],
  );
});
