import { ConversationView } from "../../src/renderer/src/screens/conversation/ConversationView.ts";
import "../../src/renderer/src/styles/tokens.css";
import {
  buildTranscript,
  firstTurns,
  sliceTurns,
  tailTurns,
  TOOL_NAMES,
  toolsSeen,
  userIndexes,
  type StressMessage,
} from "./transcript.ts";
import { checkpoint, mountHost, quantile, sleep, summarizeFrames, waitMark } from "./page.ts";

type Timing = {
  label: string;
  ms: number;
  messages: number;
  nodes: number;
};

const renderOptions = {
  sessionStatus: "idle" as const,
  revealLabel: "Reveal",
  onOpenFile: () => {},
  onRevealFile: () => {},
  onOpenUrl: () => {},
  onLoadFilePreview: async () => ({ ok: false as const, message: "skip" }),
};

function mount(): ConversationView {
  const view = new ConversationView();
  mountHost().append(view.root);
  return view;
}

function unmount(view: ConversationView): void {
  view.destroy();
  view.root.remove();
}

function nextFrame(): Promise<number> {
  return new Promise<number>((resolve) => requestAnimationFrame((now) => resolve(now)));
}

async function paint(
  view: ConversationView,
  messages: StressMessage[],
  label: string,
  timings: Timing[],
  window?: { firstMessageId: string | null; hasMore: boolean; remainingTurns: number },
): Promise<void> {
  const started = performance.now();
  await view.renderMessages(messages, { ...renderOptions, ...(window ? { window } : {}) });
  timings.push({
    label,
    ms: Math.round(performance.now() - started),
    messages: messages.length,
    nodes: document.querySelectorAll("*").length,
  });
  await nextFrame();
}

async function measureStreaming(view: ConversationView): Promise<{
  durationMs: number;
  chunks: number;
  frames: ReturnType<typeof summarizeFrames>;
}> {
  const frames: number[] = [];
  let running = true;
  let last = performance.now();
  const track = (now: number) => {
    frames.push(now - last);
    last = now;
    if (running) requestAnimationFrame(track);
  };
  requestAnimationFrame(track);

  const started = performance.now();
  const userText = "Stream a full analysis with reasoning, a shell check, and TypeScript code.";
  const msgId = "stream-a-1";
  const toolId = "stream-tc-1";

  view.appendOptimisticUserMessage(userText);
  await nextFrame();

  const reasoningChunks = Array.from(
    { length: 24 },
    (_, i) => `Step ${i + 1}: checking token budgets, virtualized slots, and cache prefixes. `,
  );
  for (const chunk of reasoningChunks) {
    view.appendStreamingReasoning(chunk, msgId);
    await nextFrame();
  }

  view.upsertRunningToolCard({
    assistantMessageId: msgId,
    toolCallId: toolId,
    name: "run_shell",
    arguments: { command: "git status --short" },
    argumentsRaw: JSON.stringify({ command: "git status --short" }),
  });
  await nextFrame();

  const markdownChunks = [
    "### Streaming Verification\n\n",
    "- Virtualized turns remain parked off-screen.\n",
    "- Markdown incremental re-render stays responsive.\n",
    "- Auto-scroll keeps the active answer pinned.\n\n",
    "```ts\n",
    ...Array.from({ length: 48 }, (_, i) => `export const streamedLine_${i} = (${i} * 2) + 1;\n`),
    "```\n\n",
    ...Array.from({ length: 24 }, (_, i) => `Paragraph ${i + 1}: checking steady frame delivery during live token deltas. `),
  ];
  for (const chunk of markdownChunks) {
    view.appendStreamingText(chunk, msgId);
    await nextFrame();
  }

  const finalTurn: StressMessage[] = [
    { id: "stream-u-1", role: "user", createdAt: Date.now(), parts: [{ type: "text", text: userText }] },
    {
      id: msgId,
      role: "assistant",
      createdAt: Date.now() + 1,
      parts: [
        { type: "reasoning", text: reasoningChunks.join("") },
        { type: "tool_call", id: toolId, name: "run_shell", status: "done", arguments: { command: "git status --short" }, argumentsRaw: JSON.stringify({ command: "git status --short" }) },
      ],
    },
    {
      id: "stream-t-1",
      role: "tool",
      toolCallId: toolId,
      createdAt: Date.now() + 2,
      parts: [{ type: "tool_result", toolCallId: toolId, returnCode: 0, content: [{ type: "text", text: "M stress/src/conversation.ts" }] }],
    },
    {
      id: "stream-a-2",
      role: "assistant",
      createdAt: Date.now() + 3,
      parts: [{ type: "text", text: markdownChunks.join("") }],
    },
  ];
  await view.finalizeTurn(finalTurn, renderOptions);
  await nextFrame();
  running = false;
  await nextFrame();

  return {
    durationMs: Math.round(performance.now() - started),
    chunks: reasoningChunks.length + markdownChunks.length,
    frames: summarizeFrames(frames),
  };
}

async function measureLoadEarlier(
  view: ConversationView,
  all: StressMessage[],
  timings: Timing[],
): Promise<{ pagesLoaded: number; maxPageMs: number; p95PageMs: number; totalMs: number; error: string | null }> {
  const totalTurns = userIndexes(all).length;
  const pageSize = 40;
  let loadedFrom = Math.max(0, totalTurns - 10);
  const initial = sliceTurns(all, loadedFrom, totalTurns);
  await paint(view, initial, "paginate-initial", timings, {
    firstMessageId: initial[0]?.id ?? null,
    hasMore: loadedFrom > 0,
    remainingTurns: loadedFrom,
  });

  const pageMs: number[] = [];
  let loadError: string | null = null;
  const started = performance.now();
  while (loadedFrom > 0) {
    const cursor = view.currentWindowFirstMessageId();
    if (!cursor) break;
    const nextFrom = Math.max(0, loadedFrom - pageSize);
    const pageMessages = sliceTurns(all, nextFrom, loadedFrom);
    if (pageMessages.length === 0) break;
    const pageStart = performance.now();
    try {
      await view.loadEarlierMessages(cursor, {
        messages: pageMessages,
        window: {
          firstMessageId: pageMessages[0]?.id ?? null,
          hasMore: nextFrom > 0,
          remainingTurns: nextFrom,
        },
      });
    } catch (err) {
      loadError = err instanceof Error ? err.message : String(err);
      break;
    }
    const elapsed = Math.round(performance.now() - pageStart);
    pageMs.push(elapsed);
    timings.push({
      label: `load-earlier-${nextFrom}`,
      ms: elapsed,
      messages: pageMessages.length,
      nodes: document.querySelectorAll("*").length,
    });
    loadedFrom = nextFrom;
    await nextFrame();
  }
  return {
    pagesLoaded: pageMs.length,
    maxPageMs: pageMs.length === 0 ? 0 : Math.max(...pageMs),
    p95PageMs: Math.round(quantile(pageMs, 0.95)),
    totalMs: Math.round(performance.now() - started),
    error: loadError,
  };
}

async function scrollFull(view: ConversationView, durationMs: number): Promise<{
  frames: ReturnType<typeof summarizeFrames>;
  scrollSpanPx: number;
  domNodesDuringScroll: number;
}> {
  const scroller = view.messagesEl;
  const frames: number[] = [];
  const started = performance.now();
  let last = started;
  let maxSpan = 0;
  let maxNodes = 0;
  await new Promise<void>((resolve) => {
    const step = (now: number) => {
      frames.push(now - last);
      last = now;
      const span = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      if (span > maxSpan) maxSpan = span;
      const elapsed = now - started;
      const phase = Math.min(1, elapsed / durationMs);
      const pos = phase < 0.5 ? phase * 2 : (1 - phase) * 2;
      scroller.scrollTop = Math.round(span * (1 - pos));
      if (frames.length % 15 === 0) {
        const count = document.querySelectorAll("*").length;
        if (count > maxNodes) maxNodes = count;
      }
      if (elapsed < durationMs) requestAnimationFrame(step);
      else resolve();
    };
    requestAnimationFrame(step);
  });
  return {
    frames: summarizeFrames(frames),
    scrollSpanPx: Math.round(maxSpan),
    domNodesDuringScroll: maxNodes || document.querySelectorAll("*").length,
  };
}

async function main(): Promise<void> {
  const config = await window.stress.config();
  const turns = Math.max(8, config.turns);
  const all = buildTranscript(turns, { includeNewTaskDividers: true });
  const timings: Timing[] = [];

  window.__stressPhase = "warmup";
  let view = mount();
  await paint(view, firstTurns(all, Math.min(4, turns)), "warmup", timings);
  unmount(view);
  window.__stressPhase = "warmup-settle";
  await waitMark("warmup");

  window.__stressPhase = "run";
  view = mount();
  const batch = 40;
  let live: StressMessage[] = [];
  let cursor = 0;
  const compactions: Array<{ turns: number; compacted: boolean; estimatedTokens: number; ms: number }> = [];
  let triggerTokens = 0;
  for (let count = batch; count <= turns; count += batch) {
    const slice = firstTurns(all, count);
    live = live.concat(slice.slice(cursor));
    cursor = slice.length;
    await paint(view, tailTurns(live, 5), `tail-${count}`, timings);
  }
  if (cursor < all.length) {
    live = live.concat(all.slice(cursor));
    await paint(view, tailTurns(live, 5), `tail-${turns}`, timings);
  }

  const streamStats = await measureStreaming(view);

  const started = performance.now();
  const result = await window.stress.compact(live);
  const ms = Math.round(performance.now() - started);
  if (result.error) throw new Error(result.error);
  triggerTokens = result.triggerTokens;
  live = result.messages as StressMessage[];
  compactions.push({ turns, compacted: result.compacted, estimatedTokens: result.estimatedTokens, ms });
  console.log(`compact turns=${turns} compacted=${result.compacted} tokens=${result.estimatedTokens} ${ms}ms`);

  const loadEarlierStats = await measureLoadEarlier(view, live, timings);
  await paint(view, live, "full", timings);
  await checkpoint("full-mount-1", live.length);

  window.__stressPhase = "idle";
  const idleScroll = await scrollFull(view, 3500);

  window.__stressPhase = "run";
  unmount(view);
  await sleep(900);
  await checkpoint("after-unmount-1", 0);

  view = mount();
  await paint(view, live, "full-remount", timings);
  await checkpoint("full-mount-2", live.length);
  unmount(view);
  await sleep(900);
  await checkpoint("after-unmount-2", 0);

  const seen = toolsSeen(all);
  const markerCount = live.filter((message) => message.parts.some((part) => part.type === "context_compaction")).length;
  const newTaskCount = live.filter((message) => message.parts.some((part) => part.type === "context_new_task")).length;
  const compactedPasses = compactions.filter((pass) => pass.compacted);
  const last = compactions[compactions.length - 1];
  const fullTiming = timings.find((timing) => timing.label === "full");
  const stats = {
    scenario: "conversation",
    turns,
    timings,
    compactions,
    compacted: compactedPasses.length > 0,
    compactedCount: compactedPasses.length,
    estimatedTokens: last?.estimatedTokens ?? 0,
    triggerTokens,
    maxCompactMs: compactions.reduce((max, pass) => Math.max(max, pass.ms), 0),
    markerCount,
    newTaskCount,
    catalog: [...TOOL_NAMES],
    toolsSeen: seen,
    fullRenderMs: fullTiming?.ms ?? 0,
    domNodesFull: fullTiming?.nodes ?? 0,
    domNodesDuringScroll: idleScroll.domNodesDuringScroll,
    scrollSpanPx: idleScroll.scrollSpanPx,
    domNodesEnd: document.querySelectorAll("*").length,
    tailP95Ms: Math.round(quantile(timings.filter((timing) => /^tail-\d+$/.test(timing.label)).map((timing) => timing.ms), 0.95)),
    streamDurationMs: streamStats.durationMs,
    streamChunks: streamStats.chunks,
    streamFps: streamStats.frames.fps,
    streamWorstFps: streamStats.frames.worstFps,
    streamMaxFrameMs: streamStats.frames.maxFrameMs,
    loadEarlierPages: loadEarlierStats.pagesLoaded,
    loadEarlierP95Ms: loadEarlierStats.p95PageMs,
    loadEarlierMaxMs: loadEarlierStats.maxPageMs,
    loadEarlierError: loadEarlierStats.error,
    idleFrameCount: idleScroll.frames.count,
    idleFps: idleScroll.frames.fps,
    idleWorstFps: idleScroll.frames.worstFps,
    idleMaxFrameMs: idleScroll.frames.maxFrameMs,
    idleLongFrames: idleScroll.frames.longFrames,
  };

  window.__stressPhase = "settle";
  await waitMark("settle");
  await window.stress.finish(stats);
}

void main().catch((err: unknown) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  console.error(message);
  window.stress.fail(message);
});
