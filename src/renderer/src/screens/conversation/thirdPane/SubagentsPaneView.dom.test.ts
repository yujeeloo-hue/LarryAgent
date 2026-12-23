import assert from "node:assert/strict";
import Module from "node:module";
import { before, describe, test } from "node:test";
import { parseHTML } from "linkedom";
import type {
  SubagentRunSummary,
  SubagentTranscript,
} from "../../../../../session/subagentTypes.js";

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
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  requestAnimationFrame: (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  },
  cancelAnimationFrame: () => {},
});

let SubagentsPaneView: typeof import("./SubagentsPaneView.js").SubagentsPaneView;

before(async () => {
  ({ SubagentsPaneView } = await import("./SubagentsPaneView.js"));
});

function makeRun(overrides: Partial<SubagentRunSummary> = {}): SubagentRunSummary {
  const now = Date.now();
  return {
    id: "sa-1",
    batchId: "batch-1",
    priority: 1,
    progressText: "",
    parentToolCallId: "tc-1",
    name: "Explore dock styles",
    role: "explore",
    status: "running",
    createdAt: now - 5_000,
    updatedAt: now,
    ...overrides,
  };
}

function makeTranscript(run: SubagentRunSummary, text: string): SubagentTranscript {
  return {
    run,
    messages: [
      {
        id: "m-1",
        role: "assistant",
        createdAt: run.createdAt + 100,
        parts: [{ type: "text", text }],
      },
    ],
  };
}

async function flushAsync(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

describe("SubagentsPaneView", () => {
  test("renders minimal empty state when there are no runs", (ctx) => {
    const view = new SubagentsPaneView({});
    ctx.after(() => view.destroy());

    assert.equal(view.listEl.hidden, true);
    assert.equal(view.root.querySelector<HTMLElement>(".tp-sa-head")!.hidden, true);
    assert.equal(view.root.querySelector<HTMLElement>(".tp-sa-transcript")!.hidden, true);
    const empty = view.root.querySelector<HTMLElement>(".tp-sa-empty")!;
    assert.equal(empty.hidden, false);
    assert.match(empty.textContent ?? "", /No subagent runs yet/);
  });

  test("lists runs cleanly, shows Stop only when live, and routes Stop click", async (ctx) => {
    const stoppedIds: string[] = [];
    const runLive = makeRun({ id: "sa-live", parentToolCallId: "tc-live", name: "Audit CSS", role: "explore", status: "running", createdAt: Date.now() - 12_000 });
    const runDone = makeRun({ id: "sa-done", parentToolCallId: "tc-done", name: "Write tests", role: "worker", status: "completed", createdAt: Date.now() - 60_000, updatedAt: Date.now() - 40_000 });
    const runErr = makeRun({ id: "sa-err", parentToolCallId: "tc-err", name: "Check build", role: "general", status: "error", createdAt: Date.now() - 90_000, updatedAt: Date.now() - 80_000 });

    const view = new SubagentsPaneView({
      sessionId: "sess-1",
      listSubagents: async () => [runLive, runDone, runErr],
      getSubagentTranscript: async (_sid, id) => {
        const match = [runLive, runDone, runErr].find((r) => r.id === id);
        return match ? makeTranscript(match, `Transcript for ${match.id}`) : null;
      },
      onStopSubagent: async (id) => {
        stoppedIds.push(id);
      },
    });
    ctx.after(() => view.destroy());
    document.body.append(view.root);

    view.setRuns([runLive, runDone, runErr]);
    view.setVisible(true);
    await flushAsync();

    const rows = Array.from(view.listEl.querySelectorAll<HTMLButtonElement>(".tp-bg-row"));
    assert.equal(rows.length, 3);
    assert.deepEqual(
      rows.map((row) => row.dataset.saRunId),
      ["sa-err", "sa-done", "sa-live"],
      "runs stay in chronological creation order",
    );
    const liveRow = rows[2]!;
    assert.equal(liveRow.querySelector(".tp-bg-row-name")!.textContent, "Audit CSS");
    assert.equal(liveRow.querySelector<HTMLElement>("[data-sa-elapsed-id]")!.dataset.saElapsedId, "sa-live");

    const rolePill = view.root.querySelector<HTMLElement>(".tp-sa-role")!;
    assert.equal(rolePill.dataset.role, "explore");
    assert.equal(rolePill.textContent, "explore");

    const stopBtn = view.root.querySelector<HTMLButtonElement>(".tp-action-btn.is-stop")!;
    assert.equal(stopBtn.hidden, false);
    stopBtn.dispatchEvent(new window.Event("click", { bubbles: true }));
    await flushAsync();
    assert.deepEqual(stoppedIds, ["sa-live"]);

    // Switching to completed run hides Stop button and updates role pill
    view.openByToolCallId("tc-done");
    await flushAsync();
    assert.equal(view.getActiveRunId(), "sa-done");
    assert.equal(rolePill.dataset.role, "worker");
    assert.equal(stopBtn.hidden, true);
    assert.match(view.root.querySelector(".tp-sa-transcript")!.textContent ?? "", /Transcript for sa-done/);

    // Failed run shows Failed status meta
    const errRow = view.listEl.querySelector<HTMLElement>('[data-sa-run-id="sa-err"]')!;
    assert.match(errRow.querySelector(".tp-bg-row-meta")!.textContent ?? "", /Failed/);
  });

  test("appends live streaming tail reasoning and delta for active run", async (ctx) => {
    const runLive = makeRun({ id: "sa-stream", status: "running" });
    const view = new SubagentsPaneView({
      sessionId: "sess-1",
      listSubagents: async () => [runLive],
      getSubagentTranscript: async () => makeTranscript(runLive, "Initial"),
    });
    ctx.after(() => view.destroy());
    document.body.append(view.root);

    view.setRuns([runLive]);
    view.setVisible(true);
    await flushAsync();

    view.handleStreamEvent({
      type: "subagent_live",
      id: "sa-stream",
      kind: "reasoning",
      text: "Checking styles...",
    });
    view.handleStreamEvent({
      type: "subagent_live",
      id: "sa-stream",
      kind: "delta",
      text: "Streaming update",
    });

    const tailHost = view.root.querySelector(".subagents-tail-host");
    assert.ok(tailHost, "streaming tail host mounted");
    assert.equal(
      tailHost.querySelector(".subagents-tail-reasoning")?.textContent,
      "Checking styles...",
    );
    assert.match(tailHost.querySelector(".subagents-tail")?.textContent ?? "", /Streaming update/);
    assert.ok(tailHost.querySelector(".subagents-tail-caret"));
  });

  test("switchSession resets state, drops stale responses, and refreshes new session", async (ctx) => {
    let resolveStaleList: ((runs: ReturnType<typeof makeRun>[]) => void) | null = null;
    const runB = makeRun({ id: "sa-b", name: "Session B Runner", parentToolCallId: "tc-b" });

    const view = new SubagentsPaneView({
      sessionId: "sess-a",
      listSubagents: () =>
        new Promise((resolve) => {
          resolveStaleList = resolve;
        }),
      getSubagentTranscript: async () => null,
    });
    ctx.after(() => view.destroy());
    document.body.append(view.root);

    view.setRuns([makeRun({ id: "sa-a", name: "Session A Runner" })]);
    view.setVisible(true);
    const staleRefresh = view.refresh();

    view.switchSession("sess-b", {
      listSubagents: async (sid) => (sid === "sess-b" ? [runB] : []),
      getSubagentTranscript: async (_sid, id) => makeTranscript(runB, `Transcript for ${id}`),
    });

    resolveStaleList?.([makeRun({ id: "sa-stale", name: "Stale A" })]);
    await staleRefresh;
    await flushAsync();

    assert.equal(view.getRuns().length, 1);
    assert.equal(view.getRuns()[0]?.id, "sa-b");
    assert.equal(view.getActiveRunId(), "sa-b");
    assert.match(view.root.querySelector(".tp-sa-transcript")!.textContent ?? "", /Transcript for sa-b/);
  });
});
