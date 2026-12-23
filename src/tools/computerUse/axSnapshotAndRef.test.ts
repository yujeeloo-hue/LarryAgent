import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { ToolReturnCode } from "../../session/returnCodes.js";
import type { ToolExecuteContext } from "../types.js";
import {
  computerScreenHandler,
  computerUiHandler,
  setComputerUseServiceForTests,
} from "../builtin/computerUse.js";
import { DESKTOP_AX_SNAPSHOT_PART_ID, formatCompactAxSnapshot } from "./axSnapshot.js";
import { runComputerBatch } from "./batch.js";
import { configureComputerUseCache } from "./cache.js";
import { ComputerUseService } from "./service.js";
import type { AxWindowSnapshot, ComputerUsePlatform } from "./types.js";
import { WindowAvoidance } from "./windowAvoidance.js";
import { ComputerUseError, type ComputerUseBackend } from "./worker.js";

const PNG_1PX = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/tXcAAAAASUVORK5CYII=", "base64");
const context: ToolExecuteContext = { workspacePath: "/test", fullPermissionsEnabled: true };
let tempDir: string;

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "larry-ax-ref-test-"));
  configureComputerUseCache(tempDir);
});

after(async () => {
  setComputerUseServiceForTests(null);
  configureComputerUseCache(null);
  await rm(tempDir, { recursive: true, force: true });
});

describe("single-window AX snapshots, #N native execution, and memory capture", () => {
  it("formats compact AX tables without leaking protected password values", () => {
    const snap: AxWindowSnapshot = {
      single_window: true,
      table_id: "ax_abc123def456",
      pid: 9001,
      window_id: "101",
      window_title: "Sign In",
      window_frame: { x: 0, y: 0, width: 800, height: 600 },
      elements: [
        {
          id: 1,
          role: "AXTextField",
          name: "Email",
          value: "ada@example.com",
          automation_id: "email-input",
          center: { x: 200.4, y: 120.6 },
          frame: { x: 100, y: 105, width: 200, height: 30 },
          focused: true,
        },
        {
          id: 2,
          role: "AXTextField",
          name: "Password",
          value: "SUPER_SECRET_SHOULD_NOT_APPEAR",
          center: { x: 200, y: 180 },
          frame: { x: 100, y: 165, width: 200, height: 30 },
          protected: true,
          password_present: true,
        },
        {
          id: 3,
          role: "ButtonControl",
          name: "Continue",
          center: { x: 200, y: 240 },
          frame: { x: 150, y: 225, width: 100, height: 30 },
        },
      ],
      total_found: 3,
      visited: 40,
      truncated: false,
      duration_ms: 14,
    };

    const text = formatCompactAxSnapshot(snap, "Google Chrome");
    assert.match(text, /table=ax_abc123def456/);
    assert.match(text, /#1 TextField "Email" \[id=email-input\] = "ada@example\.com" @\(200,121\) \[focused\]/);
    assert.match(text, /#2 TextField "Password" @\(200,180\) \[protected, password_present\]/);
    assert.doesNotMatch(text, /SUPER_SECRET_SHOULD_NOT_APPEAR/);
    assert.match(text, /#3 Button "Continue" @\(200,240\)/);
  });

  it("attaches single-window AX ONLY when app is specified on capture, NEVER on full-screen capture", async () => {
    const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
    const backend: ComputerUseBackend = {
      platform: "windows",
      async request<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
        calls.push({ cmd, args });
        switch (cmd) {
          case "ui.find_app":
            return { app: { pid: 5555, name: "chrome.exe", bundle_id: "" } } as T;
          case "ui.batch_state":
            return {
              pid: 5555,
              window: { id: "777", title: "Dashboard", frame: { x: 10, y: 20, width: 1000, height: 700 } },
              modal: false,
            } as T;
          case "screen.capture":
            await writeFile(String(args.path), PNG_1PX);
            return {
              path: args.path,
              width: 1000,
              height: 700,
              rect: args.region
                ? { x: 10, y: 20, width: 1000, height: 700 }
                : { x: 0, y: 0, width: 1920, height: 1080 },
              format: args.format ?? "png",
              bytes: PNG_1PX.length,
              capture_ms: 12,
              source: "gdi_memory",
            } as T;
          case "ui.snapshot":
            return {
              single_window: true,
              table_id: "ax_win123456789",
              pid: 5555,
              window_id: "777",
              window_title: "Dashboard",
              window_frame: { x: 10, y: 20, width: 1000, height: 700 },
              elements: [
                { id: 1, role: "ButtonControl", name: "Export", center: { x: 800, y: 90 }, frame: { x: 760, y: 75, width: 80, height: 30 } },
              ],
              total_found: 1,
              visited: 18,
              truncated: false,
              duration_ms: 9,
            } as T;
          default:
            return {} as T;
        }
      },
    };
    const svc = new ComputerUseService(backend, new WindowAvoidance({ settleMs: 0, idleRestoreMs: 60_000 }));
    setComputerUseServiceForTests(svc);

    // 1. Full-screen capture: NO ui.snapshot, compressed JPEG default
    const full = await computerScreenHandler({ action: "capture" }, context);
    assert.equal(full.returnCode, ToolReturnCode.Success);
    assert.equal(calls.some((c) => c.cmd === "ui.snapshot"), false, "Full-screen capture must NOT call ui.snapshot");
    assert.equal(full.content.some((p) => p.type === "text" && p.id === DESKTOP_AX_SNAPSHOT_PART_ID), false);
    const fullCapArgs = calls.find((c) => c.cmd === "screen.capture")!.args;
    assert.equal(fullCapArgs.format, "jpeg");
    assert.equal(fullCapArgs.max_edge, 1280);
    assert.equal(fullCapArgs.quality, 0.75);

    // 2. Single-window capture (app provided): captures window region + attaches compact AX table
    calls.length = 0;
    const single = await computerScreenHandler({ action: "capture", app: "Chrome" }, context);
    assert.equal(single.returnCode, ToolReturnCode.Success);
    assert.equal(calls.filter((c) => c.cmd === "ui.snapshot").length, 1);
    const axPart = single.content.find((p) => p.type === "text" && p.id === DESKTOP_AX_SNAPSHOT_PART_ID);
    assert.ok(axPart && axPart.type === "text");
    assert.match(axPart.text, /table=ax_win123456789/);
    assert.match(axPart.text, /#1 Button "Export" @\(800,90\)/);
    const body = JSON.parse((single.content[0] as { text: string }).text);
    assert.equal(body.ax.table_id, "ax_win123456789");
    assert.equal(body.ax.elements, 1);
  });

  it("eliminates double ui.find walk in computer_batch and executes native-first via ui.act_ref on both platforms", async () => {
    for (const platform of ["macos", "windows"] as ComputerUsePlatform[]) {
      const cmds: string[] = [];
      const backend: ComputerUseBackend = {
        platform,
        async request<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
          cmds.push(cmd);
          switch (cmd) {
            case "ui.find_app":
              return { app: { pid: 4242, name: "Notes", bundle_id: "com.apple.Notes" } } as T;
            case "ui.batch_state":
              return {
                pid: 4242,
                window: { id: "win-1", title: "Notes", frame: { x: 0, y: 0, width: 900, height: 600 } },
                hit_window_id: "win-1",
                modal: false,
              } as T;
            case "ui.find":
              return {
                table_id: "ax_findtable001",
                matches: [
                  {
                    role: platform === "macos" ? "AXButton" : "ButtonControl",
                    name: "Save",
                    frame: { x: 100, y: 80, width: 80, height: 30 },
                    center: { x: 140, y: 95 },
                    ref_id: 1,
                  },
                ],
                visited: 22,
                truncated: false,
              } as T;
            case "ui.act_ref":
              return {
                acted: args.action ?? "press",
                ref_id: args.id,
                table_id: args.table_id,
                clicked: { x: 140, y: 95 },
                center: { x: 140, y: 95 },
                clicks: 1,
                ...(args.action === "type" ? { typed: args.text, submitted: false, needs_submit_key: args.submit === true } : {}),
                target: { role: platform === "macos" ? "AXButton" : "ButtonControl", name: "Save", frame: { x: 100, y: 80, width: 80, height: 30 } },
                delivery: { mode: "accessibility", action: platform === "macos" ? "AXPress" : "Invoke", pid: 4242 },
              } as T;
            case "screen.frame_seq":
              return { frame_seq: 10 } as T;
            case "screen.wait_change":
              return { changed: true, waited_ms: 18, frame_seq: 11 } as T;
            case "screen.capture":
              await writeFile(String(args.path), PNG_1PX);
              return { path: args.path, width: 900, height: 600, rect: { x: 0, y: 0, width: 900, height: 600 }, format: "jpeg", bytes: PNG_1PX.length, capture_ms: 10 } as T;
            case "ui.snapshot":
              return {
                single_window: true,
                table_id: "ax_postbatch001",
                pid: 4242,
                window_id: "win-1",
                window_title: "Notes",
                window_frame: { x: 0, y: 0, width: 900, height: 600 },
                elements: [{ id: 1, role: "AXButton", name: "Save", center: { x: 140, y: 95 }, frame: { x: 100, y: 80, width: 80, height: 30 } }],
                total_found: 1,
                visited: 15,
                truncated: false,
                duration_ms: 8,
              } as T;
            case "input.sequence":
              return { x: 140, y: 95 } as T;
            case "input.activity":
              return {} as T;
            default:
              return {} as T;
          }
        },
      };
      const svc = new ComputerUseService(backend, new WindowAvoidance({ settleMs: 0, idleRestoreMs: 60_000 }));
      const res = await runComputerBatch(
        {
          app: "Notes",
          steps: [
            { action: "click", target: { name: "Save" } },
            { action: "click", ref: { table_id: "ax_prev00000001", id: 2 } },
            { action: "type", ref: { table_id: "ax_prev00000001", id: 3 }, text: "hello", submit: true },
          ],
        },
        context,
        svc,
        async () => null,
      );
      assert.equal(res.returnCode, ToolReturnCode.Success);
      // Single ui.find walk ONLY — no second walk before clicking!
      assert.equal(cmds.filter((c) => c === "ui.find").length, 1);
      // All 3 steps executed natively via ui.act_ref — zero physical input.click_at!
      assert.equal(cmds.filter((c) => c === "ui.act_ref").length, 3);
      assert.equal(cmds.includes("input.click_at"), false);
      // Checkpoint carries single-window AX table after attachment
      assert.equal(res.content[1]?.type, "attachment");
      assert.equal(res.content[2]?.type, "text");
      assert.equal(res.content[2]?.id, DESKTOP_AX_SNAPSHOT_PART_ID);
    }
  });

  it("supports computer_ui click/type/focus via #N ref with keyboard fallback and stale_target handling", async () => {
    const cmds: string[] = [];
    let staleNext = false;
    const backend: ComputerUseBackend = {
      platform: "macos",
      async request<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
        cmds.push(cmd);
        switch (cmd) {
          case "ui.act_ref":
            if (staleNext) throw new ComputerUseError("Element #1 moved by 40pt", "stale_target");
            if (args.action === "type") {
              return {
                acted: "type",
                ref_id: args.id,
                table_id: args.table_id,
                fallback_required: true,
                center: { x: 200, y: 120 },
                target: { role: "AXTextField", name: "Search", frame: { x: 100, y: 105, width: 200, height: 30 } },
                delivery: { mode: "fallback_required", pid: 4242 },
              } as T;
            }
            return {
              acted: args.action ?? "press",
              ref_id: args.id,
              table_id: args.table_id,
              center: { x: 200, y: 120 },
              target: { role: "AXButton", name: "Submit", frame: { x: 150, y: 105, width: 100, height: 30 } },
              delivery: { mode: "accessibility", action: "AXPress", pid: 4242 },
            } as T;
          case "screens":
            return { screens: [{ id: 1, is_main: true, x: 0, y: 0, width: 1000, height: 800, scale: 1, pixels_wide: 1000, pixels_high: 800 }] } as T;
          case "mouse.position":
            return { x: 200, y: 120 } as T;
          case "input.click_at":
            return { delivery: { mode: "borrowed", pid: 4242 } } as T;
          case "input.sequence":
            return { x: 200, y: 120 } as T;
          default:
            return {} as T;
        }
      },
    };
    const svc = new ComputerUseService(backend, new WindowAvoidance({ settleMs: 0, idleRestoreMs: 60_000 }));
    setComputerUseServiceForTests(svc);

    const focused = await computerUiHandler({ action: "focus", ref: { table_id: "ax_1", id: 1 } }, context);
    assert.equal(focused.returnCode, ToolReturnCode.Success);

    const typed = await computerUiHandler({ action: "type", ref: { table_id: "ax_1", id: 2 }, text: "abc", submit: true }, context);
    assert.equal(typed.returnCode, ToolReturnCode.Success);
    assert.equal(cmds.includes("input.click_at"), true, "fallback_required should click center before typing");
    assert.equal(cmds.includes("input.sequence"), true, "fallback_required should type text via keyboard");

    staleNext = true;
    const stale = await computerUiHandler({ action: "click", ref: { table_id: "ax_1", id: 1 } }, context);
    assert.equal(stale.returnCode, ToolReturnCode.GenericFailure);
    assert.match((stale.content[0] as { text: string }).text, /moved by 40pt/);
  });

  it("uses in-memory screen.ocr_region directly when supported (zero screen.capture disk I/O)", async () => {
    const cmds: string[] = [];
    const backend: ComputerUseBackend = {
      platform: "macos",
      async request<T>(cmd: string): Promise<T> {
        cmds.push(cmd);
        if (cmd === "screen.ocr_region") {
          return {
            width: 800,
            height: 600,
            rect: { x: 100, y: 50, width: 400, height: 300 },
            language: "en-US",
            lines: [{ text: "Confirm", x: 100, y: 200, width: 120, height: 40 }],
            frame_seq: 9,
            capture_ms: 4,
            ocr_ms: 32,
            source: "scstream",
          } as T;
        }
        return {} as T;
      },
    };
    const svc = new ComputerUseService(backend, new WindowAvoidance({ settleMs: 0, idleRestoreMs: 60_000 }));
    const res = await svc.ocrScreen({ lang: "en", region: { x: 100, y: 50, width: 400, height: 300 } });
    assert.equal(res.frameSeq, 9);
    assert.equal(res.lines.length, 1);
    assert.equal(res.lines[0]?.text, "Confirm");
    assert.deepEqual(cmds, ["screen.ocr_region"]);
  });
});
