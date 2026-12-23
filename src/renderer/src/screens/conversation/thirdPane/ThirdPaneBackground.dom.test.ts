import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { join } from "node:path";
import { before, describe, test } from "node:test";
import { parseHTML } from "linkedom";
import {
  mergeBackgroundTaskSnapshot,
  type BackgroundTaskSummary,
} from "../../../../../shared/backgroundTasks.js";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const { document, window } = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document,
  window,
  HTMLElement: window.HTMLElement,
  Element: window.Element,
  Node: window.Node,
  Event: window.Event,
  MouseEvent: window.MouseEvent,
  KeyboardEvent: window.KeyboardEvent,
});

let AppShellView: typeof import("../../../shell/AppShellView.js").AppShellView;
let ThirdPaneController: typeof import("./ThirdPaneController.js").ThirdPaneController;
let createMessageViewAsync: typeof import("../message/MessageView.js").createMessageViewAsync;

before(async () => {
  ({ AppShellView } = await import("../../../shell/AppShellView.js"));
  ({ ThirdPaneController } = await import("./ThirdPaneController.js"));
  ({ createMessageViewAsync } = await import("../message/MessageView.js"));
});

function makeTask(
  overrides: Partial<BackgroundTaskSummary> = {},
): BackgroundTaskSummary {
  return {
    id: "bg_dev1",
    sessionId: "sess-1",
    label: "npm run dev",
    command: "npm run dev -- --port 5173",
    cwd: "/repo",
    kind: "daemon",
    cleanup: "session",
    notifyOnExit: true,
    status: "running",
    exitCode: null,
    signal: null,
    pid: 1234,
    detectedUrls: ["http://localhost:5173"],
    logPath: "/tmp/bg_dev1.log",
    outputBytes: 128,
    startedAt: Date.now() - 15_000,
    endedAt: null,
    ...overrides,
  };
}

describe("Third Pane & Floating Dock Background Tasks UI", () => {
  test("dock stays persistently revealed while running, hides when third pane opens, unpins when idle, and CSS hides hidden action buttons", async () => {
    const shell = new AppShellView();
    const convRoot = document.createElement("div");
    shell.mainSlot.append(convRoot);
    document.body.append(shell.root);

    const subscribed: string[] = [];
    const unsubscribed: Array<string | undefined> = [];
    const stopped: string[] = [];
    const inputs: Array<{ taskId: string; input: string; signal?: string }> = [];
    const openedUrls: string[] = [];
    const revealedLogs: string[] = [];

    const controller = new ThirdPaneController(shell, convRoot, {
      loadChangeDiff: async () => null,
      onApplyCheckpoint: async () => {},
      loadTextFile: async () => ({ ok: false, message: "n/a" }),
      getDemoState: () => ({ values: {}, note: "" }),
      onSubmitDemoParams: () => {},
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: (url) => openedUrls.push(url),
      loadBackgroundTaskLog: async (taskId) => ({
        ok: true,
        taskId,
        status: "running",
        content: "VITE v6.2.0 ready\n  Local: http://localhost:5173/\n",
        offsetBytes: 0,
        nextOffsetBytes: 50,
        totalBytes: 50,
        truncated: false,
      }),
      onStopBackgroundTask: (taskId) => {
        stopped.push(taskId);
      },
      onSendBackgroundTaskInput: (taskId, input, opts) => {
        inputs.push({ taskId, input, ...(opts?.signal ? { signal: opts.signal } : {}) });
      },
      onRevealBackgroundTaskLog: (taskId) => revealedLogs.push(taskId),
      onSubscribeBackgroundTaskLog: (taskId) => subscribed.push(taskId),
      onUnsubscribeBackgroundTaskLog: (taskId) => unsubscribed.push(taskId),
    });

    try {
      const dock = convRoot.querySelector<HTMLDivElement>(".tp-inline-dock")!;
      const bgDockBtn = convRoot.querySelector<HTMLButtonElement>('[data-tp-dock-id="background"]')!;
      const bgDockBadge = bgDockBtn.querySelector<HTMLSpanElement>(".tp-dock-badge")!;

      assert.equal(convRoot.querySelector(".tp-edge-beacon"), null);
      assert.equal(dock.hidden, true);
      assert.equal(dock.classList.contains("is-revealed"), false);
      assert.equal(bgDockBtn.hidden, true);

      const t1 = makeTask();
      const t2 = makeTask({
        id: "bg_done1",
        label: "ffmpeg transcode",
        command: "ffmpeg -i a.mov out.mp4",
        kind: "job",
        status: "done",
        exitCode: 0,
        detectedUrls: [],
        startedAt: Date.now() - 45_000,
        endedAt: Date.now() - 5_000,
      });

      controller.updateBackgroundTasks([t1, t2]);

      // Entire floating dock stays persistently revealed & pinned while a task is running
      assert.equal(dock.hidden, false);
      assert.equal(dock.classList.contains("is-revealed"), true);
      assert.equal(dock.classList.contains("is-pinned"), true);
      assert.equal(convRoot.classList.contains("is-tp-dock-pinned"), true);
      assert.equal(bgDockBtn.hidden, false);
      assert.equal(bgDockBadge.textContent, "1");
      assert.equal(bgDockBadge.classList.contains("is-bg-live"), true);
      // Still collapsed -> MUST NOT have subscribed to logs yet
      assert.deepEqual(subscribed, []);

      // Window blur must not hide the pinned dock while a task is running
      window.dispatchEvent(new window.Event("blur"));
      assert.equal(dock.classList.contains("is-revealed"), true);
      assert.equal(dock.classList.contains("is-pinned"), true);

      // Clicking the Background dock button opens the Background tab and hides the dock
      bgDockBtn.click();
      assert.equal(controller.isExpanded(), true);
      assert.equal(dock.hidden, true);
      assert.deepEqual(subscribed, ["bg_dev1"]);

      // Wait a microtask for async loadBackgroundTaskLog
      await Promise.resolve();
      await Promise.resolve();

      const bgPane = shell.thirdPaneSlot.querySelector<HTMLElement>('[data-tp-view="background"]')!;
      assert.equal(bgPane.classList.contains("is-active"), true);
      const tasksTab = shell.thirdPaneSlot.querySelector<HTMLButtonElement>('[data-tp-tab="background"]')!;
      assert.ok(tasksTab.textContent?.startsWith("Tasks"));

      // Vertical task list on top with full label + green spinner (running) + meta, output header below
      const bgList = bgPane.querySelector<HTMLElement>(".tp-bg-list")!;
      assert.equal(bgList.hidden, false);
      const rows = bgList.querySelectorAll<HTMLButtonElement>(".tp-bg-row");
      assert.equal(rows.length, 2);
      assert.equal(rows[0]!.classList.contains("is-active"), true);
      assert.equal(rows[0]!.getAttribute("aria-selected"), "true");
      assert.equal(rows[1]!.getAttribute("aria-selected"), "false");
      assert.ok(rows[0]!.querySelector(".tp-bg-spinner"), "Running task should show green spinner");
      assert.equal(rows[1]!.querySelector(".tp-bg-spinner"), null);
      assert.ok(rows[1]!.querySelector(".tp-bg-status.is-done"));
      assert.equal(rows[0]!.querySelector(".tp-bg-row-name")?.textContent, "npm run dev");
      assert.equal(rows[1]!.querySelector(".tp-bg-row-name")?.textContent, "ffmpeg transcode");
      assert.ok(rows[0]!.querySelector(".tp-bg-row-meta")?.hasAttribute("data-bg-elapsed-id"));
      assert.equal(rows[1]!.querySelector(".tp-bg-row-meta")?.textContent, "40s");
      const outputHead = bgPane.querySelector<HTMLElement>(".tp-bg-output-head")!;
      assert.equal(outputHead.hidden, false);
      assert.equal(
        outputHead.querySelector(".tp-bg-output-title")?.textContent,
        "npm run dev",
      );

      // URL button + Stop button with Lucide SVG icon visible for running task
      const urlBtn = bgPane.querySelector<HTMLButtonElement>(".tp-item-actions .tp-action-btn:not(.is-stop)")!;
      const stopBtn = bgPane.querySelector<HTMLButtonElement>(".tp-action-btn.is-stop")!;
      assert.equal(urlBtn.hidden, false);
      assert.equal(urlBtn.textContent?.trim(), "localhost:5173");
      assert.equal(stopBtn.hidden, false);
      assert.ok(stopBtn.querySelector("svg"), "Stop button should render a Lucide SVG icon");

      urlBtn.click();
      assert.deepEqual(openedUrls, ["http://localhost:5173"]);

      // Initial log + linkified localhost URL + streaming chunk + \r progress replacement
      const logEl = bgPane.querySelector<HTMLElement>(".tp-bg-log")!;
      assert.ok(logEl.querySelector(".tp-bg-line.is-cmd")?.textContent?.includes("npm run dev"));
      assert.ok(logEl.querySelector("a.tp-bg-log-link"), "localhost URL should be linkified in log");

      controller.appendBackgroundTaskLogChunk({
        sessionId: "sess-1",
        taskId: "bg_dev1",
        stream: "stdout",
        text: "frame=10 speed=2x",
        replace: true,
        offsetBytes: 80,
      });
      controller.appendBackgroundTaskLogChunk({
        sessionId: "sess-1",
        taskId: "bg_dev1",
        stream: "stdout",
        text: "frame=25 speed=2.4x",
        replace: true,
        offsetBytes: 100,
      });
      const progressLines = logEl.querySelectorAll(".tp-bg-line.is-progress");
      assert.equal(progressLines.length, 1);
      assert.equal(progressLines[0]!.textContent, "frame=25 speed=2.4x");

      // Stdin input & ^C button work when running
      const stdinBar = bgPane.querySelector<HTMLElement>(".tp-bg-stdin")!;
      const footerBar = bgPane.querySelector<HTMLElement>(".tp-bg-footer")!;
      assert.equal(stdinBar.hidden, false);
      assert.equal(footerBar.hidden, true);

      const stdinInput = bgPane.querySelector<HTMLInputElement>(".tp-bg-stdin-input")!;
      stdinInput.value = "rs";
      const enterEvent = Object.assign(
        new window.Event("keydown", { bubbles: true, cancelable: true }),
        { key: "Enter" },
      );
      stdinInput.dispatchEvent(enterEvent);
      const sigintBtn = bgPane.querySelector<HTMLButtonElement>(".tp-bg-sigint")!;
      assert.ok(sigintBtn.querySelector("svg"), "SIGINT button should render an exit Lucide SVG icon");
      sigintBtn.click();
      assert.deepEqual(inputs, [
        { taskId: "bg_dev1", input: "rs" },
        { taskId: "bg_dev1", input: "", signal: "SIGINT" },
      ]);

      stopBtn.click();
      assert.deepEqual(stopped, ["bg_dev1"]);

      // Switch to finished task -> unsubscribes previous, subscribes new, updates output title, hides Stop, shows quiet footer
      rows[1]!.click();
      assert.deepEqual(unsubscribed, ["bg_dev1"]);
      assert.deepEqual(subscribed, ["bg_dev1", "bg_done1"]);
      assert.equal(
        outputHead.querySelector(".tp-bg-output-title")?.textContent,
        "ffmpeg transcode",
      );
      assert.equal(stopBtn.hidden, true);
      assert.equal(stdinBar.hidden, true);
      assert.equal(footerBar.hidden, false);
      assert.ok(footerBar.textContent?.includes("exit 0"));

      const revealBtn = footerBar.querySelectorAll<HTMLButtonElement>(".tp-icon-btn")[1]!;
      revealBtn.click();
      assert.deepEqual(revealedLogs, ["bg_done1"]);

      // Minimizing while a task is still running immediately reveals the pinned dock again
      controller.minimize();
      assert.deepEqual(unsubscribed, ["bg_dev1", "bg_done1"]);
      assert.equal(dock.hidden, false);
      assert.equal(dock.classList.contains("is-revealed"), true);
      assert.equal(dock.classList.contains("is-pinned"), true);

      // Once all tasks finish/stop, the dock unpins
      controller.updateBackgroundTasks([
        { ...t1, status: "stopped", endedAt: Date.now() },
        t2,
      ]);
      assert.equal(dock.classList.contains("is-revealed"), false);
      assert.equal(dock.classList.contains("is-pinned"), false);
      assert.equal(convRoot.classList.contains("is-tp-dock-pinned"), false);
      assert.equal(bgDockBadge.classList.contains("is-bg-live"), false);

      // CSS guard: hidden .tp-action-btn/.tp-icon-btn must override display: inline-flex,
      // pinned dock stays visible, peek metadata never wraps when task titles ellipsize,
      // and beacon CSS is gone.
      const css = readFileSync(
        join(process.cwd(), "src/renderer/src/screens/conversation/thirdPane/third-pane.css"),
        "utf8",
      );
      assert.match(css, /\.tp-bg-list\[hidden\][\s\S]*?display:\s*none\s*!important/);
      assert.match(css, /\.tp-bg-output-head\[hidden\][\s\S]*?display:\s*none\s*!important/);
      assert.match(css, /\.tp-action-btn\[hidden\][\s\S]*?display:\s*none\s*!important/);
      assert.match(css, /\.tp-icon-btn\[hidden\][\s\S]*?display:\s*none\s*!important/);
      assert.match(css, /\.tp-inline-dock\.is-pinned\s*\{[^}]*opacity:\s*1/);
      assert.match(
        css,
        /\.tp-dock-peek-meta\s*\{[^}]*flex:\s*none;[^}]*white-space:\s*nowrap;/,
        "Dock peek metadata (e.g. '1m 10s') must not shrink or wrap when titles truncate with ellipsis",
      );
      assert.match(
        css,
        /\.tp-dock-peek-head\s*>\s*:first-child\s*\{[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/,
        "Dock peek header titles must stay single-line with ellipsis",
      );
      assert.equal(css.includes("tp-edge-beacon"), false);
    } finally {
      controller.destroy();
      shell.root.remove();
    }
  });

  test("ThirdPaneController filters out missing files and images while preserving deleted Changes", async () => {
    const shell = new AppShellView();
    const convRoot = document.createElement("div");
    shell.mainSlot.append(convRoot);
    document.body.append(shell.root);

    const existing = new Set<string>(["/repo/keep.ts", "/repo/keep.png"]);
    const controller = new ThirdPaneController(shell, convRoot, {
      loadChangeDiff: async () => null,
      onApplyCheckpoint: async () => {},
      loadTextFile: async () => ({ ok: true, content: "const ok = true;" }),
      getDemoState: () => ({ values: {}, note: "" }),
      onSubmitDemoParams: () => {},
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: () => {},
      filterExistingFiles: async (paths) => paths.filter((p) => existing.has(p)),
    });

    try {
      controller.updateSnapshot({
        workspacePath: "/repo",
        sessionRunning: false,
        changeTotals: { insertions: 0, deletions: 4, fileCount: 1, activeCount: 1 },
        changes: [
          {
            id: "turn-1::deleted.ts",
            path: "/repo/deleted.ts",
            relativePath: "deleted.ts",
            name: "deleted.ts",
            action: "deleted",
            status: "applied",
            insertions: 0,
            deletions: 4,
            binary: false,
            checkpoint: {
              turnAnchorMessageId: "turn-1",
              workspacePath: "/repo",
              updatedAt: 1,
              totalInsertions: 0,
              totalDeletions: 4,
              files: [],
            },
            file: {
              pathKey: "deleted.ts",
              path: "/repo/deleted.ts",
              action: "deleted",
              insertions: 0,
              deletions: 4,
              binary: false,
              status: "applied",
              canReapply: false,
            },
          },
        ],
        codeFiles: [
          { id: "c1", path: "/repo/keep.ts", relativePath: "keep.ts", dir: "", name: "keep.ts", kind: "code", source: "read" },
          { id: "c2", path: "/repo/gone.ts", relativePath: "gone.ts", dir: "", name: "gone.ts", kind: "code", source: "read" },
        ],
        markdownDocs: [
          { id: "m1", path: "/repo/gone.md", relativePath: "gone.md", dir: "", name: "gone.md", kind: "markdown", source: "read" },
        ],
        images: [
          { id: "i1", path: "/repo/keep.png", relativePath: "keep.png", name: "keep.png", kind: "generated", toolName: "generate_image" },
          { id: "i2", path: "/repo/gone.png", relativePath: "gone.png", name: "gone.png", kind: "displayed", toolName: "display_image" },
        ],
        demos: [],
        references: [],
      });

      await Promise.resolve();
      await Promise.resolve();

      const dock = convRoot.querySelector<HTMLElement>(".tp-inline-dock")!;
      assert.equal(dock.querySelector('[data-tp-dock-id="docs"] .tp-dock-badge')?.textContent, "2");
      assert.equal(dock.querySelector('[data-tp-dock-id="changes"] .tp-dock-badge')?.textContent, "1");

      controller.expand("files");
      await Promise.resolve();
      await Promise.resolve();

      const rows = Array.from(
        shell.thirdPaneSlot.querySelectorAll<HTMLElement>('[data-tp-view="files"] .tp-list-row .tp-list-row-name'),
      ).map((el) => el.textContent);
      assert.deepEqual(rows, ["keep.ts", "keep.png"]);
      assert.equal(shell.thirdPaneSlot.querySelector<HTMLElement>('[data-tp-tab="changes"]')?.hidden, false);
    } finally {
      controller.destroy();
      shell.root.remove();
    }
  });

  test("MessageView renders background_task_notice as quiet inline notice with View logs button", async () => {
    const opened: string[] = [];
    const row = await createMessageViewAsync(
      {
        id: "m-bg-1",
        role: "user",
        parts: [
          {
            type: "background_task_notice",
            taskId: "bg_42",
            label: "ffmpeg transcode",
            status: "done",
            exitCode: 0,
            durationMs: 12_000,
          },
        ],
      },
      {
        toolNamesByCallId: new Map(),
        toolResultsByCallId: new Map(),
        plansByCreateToolCallId: new Map(),
        progressByToolCallId: new Map(),
        subagentsByToolCallId: new Map(),
        subagentNamesById: new Map(),
        pendingAsksByCallId: new Map(),
        revealLabel: "Reveal",
        onOpenFile: () => {},
        onRevealFile: () => {},
        onOpenBackgroundTask: (id) => opened.push(id),
      },
    );

    assert.ok(row);
    assert.equal(row.classList.contains("conversation-msg-bg-notice"), true);
    assert.equal(row.classList.contains("conversation-msg-user"), false);
    assert.ok(row.textContent?.includes("ffmpeg transcode"));
    const btn = row.querySelector<HTMLButtonElement>(".bg-notice-link")!;
    assert.ok(btn);
    btn.click();
    assert.deepEqual(opened, ["bg_42"]);
  });

  test("mergeBackgroundTaskSnapshot preserves stream updates arrived while bgTasks.list was in flight", () => {
    const oldDone = makeTask({ id: "bg_old", status: "done", exitCode: 0, endedAt: 2000 });
    const startedLive = makeTask({ id: "bg_live", status: "running" });
    const finishedLive = makeTask({ id: "bg_old", status: "stopped", exitCode: null, endedAt: 3000 });

    const current = new Map<string, BackgroundTaskSummary>([
      [startedLive.id, startedLive],
      [finishedLive.id, finishedLive],
    ]);
    const updatedAtSeq = new Map<string, number>([
      ["bg_live", 2],
      ["bg_old", 3],
      ["bg_removed", 4],
    ]);

    const merged = mergeBackgroundTaskSnapshot(
      [oldDone, makeTask({ id: "bg_removed", status: "done", exitCode: 0, endedAt: 1500 })],
      current,
      updatedAtSeq,
      1,
    );

    assert.equal(merged.get("bg_live")?.status, "running");
    assert.equal(merged.get("bg_old")?.status, "stopped");
    assert.equal(merged.has("bg_removed"), false);
  });
});
