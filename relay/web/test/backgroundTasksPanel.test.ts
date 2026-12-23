import test from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { parseHTML } from "linkedom";
import type { BackgroundTaskSummary } from "../../../src/shared/backgroundTasks.js";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
});

const { createBackgroundTasksPanel } = await import("../src/backgroundTasksPanel.js");

function makeTask(
  overrides: Partial<BackgroundTaskSummary> = {},
): BackgroundTaskSummary {
  return {
    id: "bg_r1",
    sessionId: "sess-r1",
    label: "vite dev",
    command: "npm run dev",
    cwd: "/repo",
    kind: "daemon",
    cleanup: "session",
    notifyOnExit: true,
    status: "running",
    exitCode: null,
    signal: null,
    pid: 1001,
    detectedUrls: ["http://localhost:5173"],
    logPath: "/tmp/bg_r1.log",
    outputBytes: 42,
    startedAt: Date.now() - 5_000,
    endedAt: null,
    ...overrides,
  };
}

test("backgroundTasksPanel loads tasks/logs, sends stdin/stop in full mode, and hides controls in readonly mode", async () => {
  let editable = true;
  const calls: Array<{ action: string; payload: Record<string, unknown> }> = [];
  const tasks: BackgroundTaskSummary[] = [
    makeTask(),
    makeTask({
      id: "bg_r2",
      label: "ffmpeg",
      command: "ffmpeg -i a.mov out.mp4",
      kind: "job",
      status: "done",
      exitCode: 0,
      detectedUrls: [],
      endedAt: Date.now() - 1_000,
    }),
  ];

  const panel = createBackgroundTasksPanel({
    canControl: () => editable,
    deviceRequest: async (action, payload) => {
      calls.push({ action, payload });
      if (action === "listBackgroundTasks") return tasks as never;
      if (action === "getBackgroundTaskLog") {
        return {
          ok: true,
          taskId: String(payload.taskId),
          status: "running",
          content: "ready on http://localhost:5173\n",
          offsetBytes: 0,
          nextOffsetBytes: 31,
          totalBytes: 31,
          truncated: false,
        } as never;
      }
      return { ok: true } as never;
    },
  });
  document.body.append(panel.root);

  try {
    panel.open("sess-r1");
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(panel.root.hidden, false);
    const rows = panel.root.querySelectorAll(".bg-panel-row");
    assert.equal(rows.length, 2);

    const stopBtn = panel.root.querySelector<HTMLButtonElement>(".bg-panel-action-btn.is-stop")!;
    assert.equal(stopBtn.hidden, false);
    assert.ok(stopBtn.querySelector("svg"), "Stop button renders Lucide circleStop SVG");

    const stdinBar = panel.root.querySelector<HTMLElement>(".bg-panel-stdin")!;
    assert.equal(stdinBar.hidden, false);

    // Send input + SIGINT
    const input = panel.root.querySelector<HTMLInputElement>(".bg-panel-stdin-input")!;
    input.value = "rs";
    input.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" }));
    panel.root.querySelector<HTMLButtonElement>(".bg-panel-sigint")!.click();
    stopBtn.click();
    await new Promise((r) => setTimeout(r, 20));

    assert.ok(calls.some((c) => c.action === "sendBackgroundTaskInput" && c.payload.input === "rs"));
    assert.ok(calls.some((c) => c.action === "sendBackgroundTaskInput" && c.payload.signal === "SIGINT"));
    assert.ok(calls.some((c) => c.action === "stopBackgroundTask" && c.payload.taskId === "bg_r1"));

    // Live update marks task stopped -> hides stop & stdin, shows footer
    panel.applyTaskUpdate("sess-r1", makeTask({ status: "stopped", endedAt: Date.now() }));
    assert.equal(stopBtn.hidden, true);
    assert.equal(stdinBar.hidden, true);
    assert.equal(panel.root.querySelector<HTMLElement>(".bg-panel-footer")!.hidden, false);

    // Readonly mode hides controls even for running tasks
    editable = false;
    panel.applyTaskUpdate("sess-r1", makeTask({ status: "running", endedAt: null }));
    assert.equal(stopBtn.hidden, true);
    assert.equal(stdinBar.hidden, true);
  } finally {
    panel.close();
    panel.root.remove();
  }
});
