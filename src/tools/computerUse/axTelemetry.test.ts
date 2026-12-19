import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { openSessionDb, sessionDbPath } from "../../session/db/openDb.js";
import {
  configureToolStats,
  getComputerUseAxSummary,
  listComputerUseAxStatsEvents,
  resetToolStats,
} from "../../toolStats/recorder.js";
import {
  computerUiHandler,
  setComputerUseServiceForTests,
} from "../builtin/computerUse.js";
import type { ToolExecuteContext } from "../types.js";
import {
  classifyComputerUseAppKind,
  countUsableUiElements,
  sanitizeRoleFilter,
} from "./axTelemetry.js";
import { runComputerBatch } from "./batch.js";
import { ComputerUseService } from "./service.js";
import type { BatchDesktopState, ComputerUsePlatform, UiElement } from "./types.js";
import { WindowAvoidance } from "./windowAvoidance.js";
import type { ComputerUseBackend } from "./worker.js";

function makeBackend(
  platform: ComputerUsePlatform,
  handler: (cmd: string, args: Record<string, unknown>) => unknown,
): ComputerUseBackend {
  return {
    platform,
    async request<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
      return handler(cmd, args) as T;
    },
  };
}

describe("axTelemetry helpers", () => {
  it("classifies browser, electron, native, and other apps across macOS and Windows", () => {
    assert.equal(classifyComputerUseAppKind("Google Chrome", "com.google.Chrome", "macos"), "browser");
    assert.equal(classifyComputerUseAppKind("Safari", "com.apple.Safari", "macos"), "browser");
    assert.equal(classifyComputerUseAppKind("Arc", "company.thebrowser.Browser", "macos"), "browser");
    assert.equal(classifyComputerUseAppKind("msedge.exe", "", "windows"), "browser");

    assert.equal(classifyComputerUseAppKind("Cursor", "com.todesktop.230313mzl4w4u92", "macos"), "electron");
    assert.equal(classifyComputerUseAppKind("Code", "com.microsoft.VSCode", "macos"), "electron");
    assert.equal(classifyComputerUseAppKind("code.exe", "", "windows"), "electron");
    assert.equal(classifyComputerUseAppKind("企业微信", "com.tencent.WeWorkMac", "macos"), "electron");
    assert.equal(classifyComputerUseAppKind("飞书", "", "macos"), "electron");

    assert.equal(classifyComputerUseAppKind("System Settings", "com.apple.systempreferences", "macos"), "native");
    assert.equal(classifyComputerUseAppKind("Xcode", "com.apple.dt.Xcode", "macos"), "native");
    assert.equal(classifyComputerUseAppKind("explorer.exe", "", "windows"), "native");
    assert.equal(classifyComputerUseAppKind("notepad.exe", "", "windows"), "native");

    assert.equal(classifyComputerUseAppKind("ResearchApp", "io.example.research", "macos"), "other");
    assert.equal(classifyComputerUseAppKind("CustomGame.exe", "", "windows"), "other");
  });

  it("counts only elements with non-empty names and positive frames as usable", () => {
    const items: UiElement[] = [
      { role: "AXButton", name: "Submit", frame: { x: 0, y: 0, width: 80, height: 30 } },
      { role: "AXButton", name: "   ", frame: { x: 0, y: 0, width: 80, height: 30 } },
      { role: "AXButton", name: "Hidden", frame: { x: 0, y: 0, width: 0, height: 30 } },
      { role: "AXButton", name: "NoFrame", frame: null },
    ];
    assert.equal(countUsableUiElements(items), 1);
  });

  it("sanitizes role filters to safe identifier strings only", () => {
    assert.equal(sanitizeRoleFilter("AXButton"), "AXButton");
    assert.equal(sanitizeRoleFilter("ButtonControl"), "ButtonControl");
    assert.equal(sanitizeRoleFilter("my secret text with spaces"), undefined);
    assert.equal(sanitizeRoleFilter(""), undefined);
  });
});

describe("computer_ui and computer_batch AX telemetry recording", () => {
  let tempRoot: string;
  let db: ReturnType<typeof openSessionDb>;

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), "jellybot-ax-int-"));
    db = openSessionDb(tempRoot);
    configureToolStats({ db, enabled: true });
  });

  afterEach(() => {
    setComputerUseServiceForTests(null);
    configureToolStats({ db: null as never, enabled: true });
    db.close();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  const baseContext = (toolCallId: string): ToolExecuteContext => ({
    workspacePath: "/tmp",
    fullPermissionsEnabled: true,
    sessionId: "sess-ax-1",
    toolCallId,
  });

  it("records computer_ui find, click, hit_test, dock, menubar while skipping windows and dry_run click, without leaking text", async () => {
    const manyMatches: UiElement[] = Array.from({ length: 60 }, (_, i) => ({
      role: "AXButton",
      name: i % 2 === 0 ? `Btn ${i}` : "",
      frame: i < 55 ? { x: 10, y: 10, width: 40, height: 20 } : { x: 0, y: 0, width: 0, height: 0 },
      center: { x: 30, y: 20 },
    }));

    let findMode: "many" | "empty_trunc" | "one" = "many";
    const backend = makeBackend("macos", (cmd) => {
      switch (cmd) {
        case "ui.find_app":
          return { app: { pid: 4242, name: "Google Chrome", bundle_id: "com.google.Chrome" } };
        case "ui.windows":
          return { windows: [{ title: "Sensitive Window Title", x: 0, y: 0, width: 800, height: 600, active: true }] };
        case "system.info":
          return { frontmost_pid: 4242, screens: [], permissions: { accessibility: true, screen_capture: true, hints: [] } };
        case "ui.find":
          if (findMode === "many") return { matches: manyMatches, visited: 1200, truncated: false };
          if (findMode === "empty_trunc") return { matches: [], visited: 8000, truncated: true };
          return { matches: [manyMatches[0]!], visited: 420, truncated: false };
        case "screens":
          return { screens: [{ id: 1, is_main: true, x: 0, y: 0, width: 1200, height: 800, scale: 2, pixels_wide: 2400, pixels_high: 1600 }] };
        case "mouse.position":
          return { x: 10, y: 10 };
        case "input.hover":
          return {};
        case "input.click_at":
          return { delivery: { mode: "borrowed", pid: 4242 } };
        case "ui.dock":
          return { icons: [{ role: "AXDockItem", name: "Chrome", frame: { x: 0, y: 0, width: 48, height: 48 }, center: { x: 24, y: 24 } }] };
        case "ui.menubar":
          return { app_pid: 4242, items: [{ menu: "File", frame: { x: 10, y: 0, width: 30, height: 22 }, center: { x: 25, y: 11 } }] };
        case "ui.hit_test":
          return { pid: 4242, window_title: "Secret Page", element: { role: "AXLink", name: "Secret Link", frame: { x: 1, y: 1, width: 50, height: 20 } } };
        default:
          return {};
      }
    });
    setComputerUseServiceForTests(new ComputerUseService(backend, new WindowAvoidance({ settleMs: 0, idleRestoreMs: 60_000 })));

    // windows should NOT emit an AX event
    await computerUiHandler({ action: "windows", app: "Chrome" }, baseContext("c-win"));

    // find with 60 matches (30 with non-empty names, of which 28 have positive width -> usableCount = 28)
    await computerUiHandler(
      { action: "find", app: "Chrome", role: "Button", name: "TOP_SECRET_QUERY", window_title: "PRIVATE_WINDOW" },
      baseContext("c-find-many"),
    );

    // find empty + truncated
    findMode = "empty_trunc";
    await computerUiHandler({ action: "find", app: "Chrome", role: "AXLink", name: "Missing" }, baseContext("c-find-empty"));

    // click dry_run should NOT emit an AX event
    findMode = "one";
    await computerUiHandler({ action: "click", app: "Chrome", name: "Btn 0", dry_run: true }, baseContext("c-click-dry"));

    // real click hit
    await computerUiHandler({ action: "click", app: "Chrome", name: "Btn 0" }, baseContext("c-click-hit"));

    // click index_out_of_range
    await computerUiHandler({ action: "click", app: "Chrome", name: "Btn 0", index: 3 }, baseContext("c-click-oob"));

    // click empty_truncated
    findMode = "empty_trunc";
    await computerUiHandler({ action: "click", app: "Chrome", name: "Missing" }, baseContext("c-click-empty"));

    // dock, menubar, hit_test
    await computerUiHandler({ action: "dock", name: "Chrome" }, baseContext("c-dock"));
    await computerUiHandler({ action: "menubar", menu: "File" }, baseContext("c-menu"));
    await computerUiHandler({ action: "hit_test", x: 10, y: 10 }, baseContext("c-hit"));

    const events = listComputerUseAxStatsEvents({ limit: 50 });
    assert.equal(events.length, 8);
    const byCall = new Map(events.map((e) => [e.toolCallId, e]));

    assert.equal(byCall.has("c-win"), false, "windows action is excluded");
    assert.equal(byCall.has("c-click-dry"), false, "dry_run click is excluded");

    const findMany = byCall.get("c-find-many")!;
    assert.equal(findMany.action, "find");
    assert.equal(findMany.appKind, "browser");
    assert.equal(findMany.roleFilter, "AXButton");
    assert.equal(findMany.hasName, true);
    assert.equal(findMany.hasWindowTitle, true);
    assert.equal(findMany.outcome, "hit");
    assert.equal(findMany.matchCount, 60);
    assert.equal(findMany.usableCount, 28);
    assert.equal(findMany.visited, 1200);
    assert.equal(findMany.truncated, false);

    const findEmpty = byCall.get("c-find-empty")!;
    assert.equal(findEmpty.outcome, "empty_truncated");
    assert.equal(findEmpty.truncated, true);
    assert.equal(findEmpty.visited, 8000);

    assert.equal(byCall.get("c-click-hit")?.outcome, "hit");
    assert.equal(byCall.get("c-click-oob")?.outcome, "index_out_of_range");
    assert.equal(byCall.get("c-click-empty")?.outcome, "empty_truncated");
    assert.equal(byCall.get("c-dock")?.appKind, "native");
    assert.equal(byCall.get("c-dock")?.outcome, "hit");
    assert.equal(byCall.get("c-menu")?.outcome, "hit");
    assert.equal(byCall.get("c-hit")?.outcome, "hit");
    assert.equal(byCall.get("c-hit")?.usableCount, 1);

    // Privacy check: none of the queried text or titles appear anywhere in the DB rows
    const serialized = JSON.stringify(events);
    assert.equal(serialized.includes("TOP_SECRET_QUERY"), false);
    assert.equal(serialized.includes("PRIVATE_WINDOW"), false);
    assert.equal(serialized.includes("Secret Page"), false);
    assert.equal(serialized.includes("Secret Link"), false);

    // End-to-end report script check on the real temp SQLite DB
    const scriptPath = resolve("scripts/ax-stats-report.mjs");
    const jsonOut = execFileSync(process.execPath, [scriptPath, "--db", sessionDbPath(tempRoot), "--json"], {
      encoding: "utf8",
    });
    const report = JSON.parse(jsonOut);
    assert.equal(report.telemetry.available, true);
    assert.equal(report.telemetry.total, 8);
    assert.equal(report.telemetry.overall.hits, 5);
    assert.equal(report.telemetry.overall.empty, 2);
    assert.equal(report.telemetry.overall.errors, 1);

    // resetToolStats clears AX events as well
    resetToolStats();
    assert.equal(getComputerUseAxSummary().length, 0);
  });

  it("records computer_batch batch_click and batch_wait outcomes", async () => {
    const winFrame = { x: 0, y: 0, width: 800, height: 600 };
    const state: BatchDesktopState = {
      pid: 777,
      window: { id: "w1", title: "App Window", frame: winFrame },
      modal: false,
      focused: { role: "AXTextField", name: "Query", protected: false },
    };
    const btn: UiElement = {
      role: "AXButton", name: "Save", frame: { x: 20, y: 20, width: 80, height: 30 }, center: { x: 60, y: 35 },
    };
    let currentMatches: UiElement[] = [btn];
    let truncated = false;

    const backend = makeBackend("macos", (cmd, args) => {
      switch (cmd) {
        case "ui.find_app":
          return { app: { pid: 777, name: "Cursor", bundle_id: "com.todesktop.230313mzl4w4u92" } };
        case "ui.batch_state":
          return { ...state, ...(typeof args.x === "number" ? { hit_window_id: "w1" } : {}) };
        case "ui.find":
          return { matches: currentMatches, visited: 320, truncated };
        case "screens":
          return { screens: [{ id: 1, is_main: true, x: 0, y: 0, width: 800, height: 600, scale: 1, pixels_wide: 800, pixels_high: 600 }] };
        case "mouse.position":
          return { x: 10, y: 10 };
        case "input.hover":
          return {};
        case "input.click_at":
          return { delivery: { mode: "borrowed", pid: 777 } };
        case "screen.capture":
          throw new Error("skip capture in test");
        default:
          return {};
      }
    });
    const svc = new ComputerUseService(backend, new WindowAvoidance({ settleMs: 0, idleRestoreMs: 60_000 }));

    // 1. Successful batch_click + batch_wait (focused + appears)
    await runComputerBatch(
      {
        app: "Cursor",
        steps: [
          { action: "click", target: { name: "Save", role: "AXButton" } },
          { action: "wait_for", until: "focused", target: { name: "Query", role: "AXTextField" } },
          { action: "wait_for", until: "appears", target: { name: "Save", role: "AXButton" } },
        ],
      },
      baseContext("b-ok"),
      svc,
      async () => null,
    );

    // 2. Ambiguous batch_click (2 matches)
    currentMatches = [btn, { ...btn, center: { x: 160, y: 35 } }];
    await runComputerBatch(
      { app: "Cursor", steps: [{ action: "click", target: { name: "Save", role: "AXButton" } }] },
      baseContext("b-ambig"),
      svc,
      async () => null,
    );

    // 3. Disabled batch_click
    currentMatches = [{ ...btn, enabled: false }];
    await runComputerBatch(
      { app: "Cursor", steps: [{ action: "click", target: { name: "Save", role: "AXButton" } }] },
      baseContext("b-disabled"),
      svc,
      async () => null,
    );

    // 4. Timeout batch_wait with empty matches
    currentMatches = [];
    truncated = true;
    await runComputerBatch(
      { app: "Cursor", steps: [{ action: "wait_for", until: "appears", target: { name: "Save" }, timeout_s: 0.25 }] },
      baseContext("b-timeout"),
      svc,
      async () => null,
    );

    const events = listComputerUseAxStatsEvents({ limit: 50 });
    assert.equal(events.length, 6);
    assert.ok(events.every((e) => e.source === "computer_batch" && e.appKind === "electron"));

    const okEvents = events.filter((e) => e.toolCallId === "b-ok");
    assert.equal(okEvents.length, 3);
    assert.deepEqual(
      okEvents.map((e) => `${e.action}:${e.outcome}`).sort(),
      ["batch_click:hit", "batch_wait:hit", "batch_wait:hit"],
    );

    assert.equal(events.find((e) => e.toolCallId === "b-ambig")?.outcome, "ambiguous");
    assert.equal(events.find((e) => e.toolCallId === "b-disabled")?.outcome, "disabled");
    assert.equal(events.find((e) => e.toolCallId === "b-timeout")?.outcome, "empty_truncated");
  });
});
