import * as monaco from "monaco-editor";
import { EditorAreaController } from "../../src/renderer/src/devmode/EditorAreaController.ts";
import "../../src/renderer/src/styles/tokens.css";
import "../../src/renderer/src/devmode/devmode.css";
import { checkpoint, mountHost, quantile, sleep, summarizeFrames, waitMark } from "./page.ts";

function modelCount(): number {
  return monaco.editor.getModels().length;
}

function nextFrame(): Promise<number> {
  return new Promise<number>((resolve) => requestAnimationFrame((now) => resolve(now)));
}

async function waitUntil(predicate: () => boolean, label: string, timeoutMs = 20_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (predicate()) return;
    await sleep(30);
  }
  throw new Error(`timeout: ${label} (models=${modelCount()})`);
}

function activeModel(editor: EditorAreaController): monaco.editor.ITextModel | null {
  const active = editor.getOpenFiles().activeFile;
  if (!active) return null;
  const models = monaco.editor.getModels();
  const normalized = active.replace(/\\/g, "/").toLowerCase();
  const byUri = models.find((model) => decodeURIComponent(model.uri.path).replace(/^\/([a-z]:)/i, "$1").toLowerCase() === normalized);
  return byUri ?? models[models.length - 1] ?? null;
}

function isActiveTabDirty(): boolean {
  return document.querySelector(".devmode-tab.is-active.is-dirty") !== null;
}

async function openFile(editor: EditorAreaController, path: string): Promise<number> {
  const before = modelCount();
  const started = performance.now();
  await editor.openFile(path);
  await waitUntil(() => modelCount() > before, `open ${path}`);
  await nextFrame();
  return performance.now() - started;
}

async function editActiveModel(editor: EditorAreaController, marker: string): Promise<void> {
  const model = activeModel(editor);
  if (!model) throw new Error("no active model for edit");
  const lastLine = model.getLineCount();
  const lastCol = model.getLineMaxColumn(lastLine);
  model.pushEditOperations(
    [],
    [{
      range: new monaco.Range(lastLine, lastCol, lastLine, lastCol),
      text: `\nconst stressEdit_${marker} = ${Date.now()};`,
    }],
    () => null,
  );
  await waitUntil(() => isActiveTabDirty(), `dirty after edit ${marker}`, 5_000);
}

async function saveActiveEditor(): Promise<number> {
  const started = performance.now();
  const input = document.querySelector<HTMLElement>(
    ".monaco-editor .native-edit-context, .monaco-editor textarea.inputarea, .monaco-editor [role='textbox']",
  );
  if (!input) throw new Error("missing monaco input target for save");
  input.focus();
  const isMac = navigator.platform.toLowerCase().includes("mac");
  input.dispatchEvent(new KeyboardEvent("keydown", {
    key: "s",
    code: "KeyS",
    keyCode: 83,
    which: 83,
    ctrlKey: !isMac,
    metaKey: isMac,
    bubbles: true,
    cancelable: true,
  }));
  await waitUntil(() => !isActiveTabDirty(), "save clears dirty flag", 5_000);
  return performance.now() - started;
}

async function closeCleanActive(editor: EditorAreaController): Promise<number> {
  const before = modelCount();
  const started = performance.now();
  if (!editor.closeActiveTab()) throw new Error("close refused");
  await waitUntil(() => modelCount() < before, "close tab");
  return performance.now() - started;
}

async function closeDirtyActive(editor: EditorAreaController): Promise<number> {
  const before = modelCount();
  const started = performance.now();
  if (!editor.closeActiveTab()) throw new Error("dirty close refused");
  await waitUntil(() => document.querySelector("dialog.message-panel .message-panel-accept") !== null, "discard dialog", 5_000);
  const accept = document.querySelector<HTMLButtonElement>("dialog.message-panel .message-panel-accept");
  if (!accept) throw new Error("discard button missing");
  accept.click();
  await waitUntil(() => modelCount() < before && document.querySelector("dialog.message-panel") === null, "close dirty tab");
  return performance.now() - started;
}

async function toggleDiffRoundtrip(): Promise<number> {
  const button = document.querySelector<HTMLButtonElement>('button[aria-label*="diff" i]');
  if (!button || button.disabled) throw new Error("diff button unavailable");
  const before = modelCount();
  const started = performance.now();
  button.click();
  await waitUntil(() => modelCount() > before && button.classList.contains("is-on"), "diff enable", 8_000);
  await nextFrame();
  button.click();
  await waitUntil(() => modelCount() === before && !button.classList.contains("is-on"), "diff disable", 8_000);
  await nextFrame();
  return performance.now() - started;
}

async function scrollActiveEditor(durationMs: number): Promise<ReturnType<typeof summarizeFrames>> {
  const scroller = document.querySelector<HTMLElement>(".monaco-scrollable-element");
  const frames: number[] = [];
  const started = performance.now();
  let last = started;
  await new Promise<void>((resolve) => {
    const step = (now: number) => {
      frames.push(now - last);
      last = now;
      const elapsed = now - started;
      if (scroller) {
        const phase = Math.min(1, elapsed / durationMs);
        const pos = phase < 0.5 ? phase * 2 : (1 - phase) * 2;
        scroller.scrollTop = Math.round(pos * 4000);
      }
      if (elapsed < durationMs) requestAnimationFrame(step);
      else resolve();
    };
    requestAnimationFrame(step);
  });
  return summarizeFrames(frames);
}

async function main(): Promise<void> {
  const config = await window.stress.config();
  if (!config.workspace || config.files.length === 0) {
    throw new Error("stress workspace has no files");
  }
  const coreFiles = config.files.filter((file) => !file.includes("batch-"));
  const probeFiles = coreFiles.length > 0 ? coreFiles : config.files.slice(0, 7);
  const stackFiles = config.files.slice(0, Math.min(30, config.files.length));
  const hugeFile = probeFiles.find((file) => file.endsWith("huge.ts")) ?? probeFiles[0]!;

  const editor = new EditorAreaController({
    getWorkspaceRoot: () => config.workspace,
  });
  editor.mount(mountHost());
  await sleep(50);

  const fileName = (path: string) => path.split(/[/\\]/).pop() || path;
  const repeats = Math.max(1, config.fileRepeats || 4);

  window.__stressPhase = "probe";
  await checkpoint("editor-only", modelCount());
  await openFile(editor, probeFiles[0]!);
  await editActiveModel(editor, "warmup");
  await saveActiveEditor();
  await closeCleanActive(editor);
  const baseline = modelCount();
  await checkpoint("after-first-file", baseline);
  window.__stressPhase = "warmup-settle";
  await waitMark("warmup");

  window.__stressPhase = "probe";
  for (const path of probeFiles) {
    for (let repeat = 0; repeat < repeats; repeat += 1) {
      await openFile(editor, path);
      await editActiveModel(editor, `probe_${repeat}`);
      await saveActiveEditor();
      await closeCleanActive(editor);
    }
    await checkpoint(`file:${fileName(path)}`, modelCount());
  }

  window.__stressPhase = "run";
  const openMs: number[] = [];
  const closeMs: number[] = [];
  const saveMs: number[] = [];
  const diffMs: number[] = [];
  let editCount = 0;
  let discardCount = 0;
  let modelPeak = baseline;
  const cycles = Math.max(4, config.cycles);
  let stepIndex = 0;
  for (let cycle = 0; cycle < cycles; cycle += 1) {
    for (const path of probeFiles) {
      stepIndex += 1;
      openMs.push(await openFile(editor, path));
      modelPeak = Math.max(modelPeak, modelCount());

      await editActiveModel(editor, `c${cycle}_${stepIndex}`);
      editCount += 1;

      if (stepIndex % 4 === 0) {
        diffMs.push(await toggleDiffRoundtrip());
      }

      if (stepIndex % 3 === 0) {
        closeMs.push(await closeDirtyActive(editor));
        discardCount += 1;
      } else {
        saveMs.push(await saveActiveEditor());
        const model = activeModel(editor);
        if (model) {
          model.undo();
          model.redo();
        }
        closeMs.push(await closeCleanActive(editor));
      }
    }
    if ((cycle + 1) % 4 === 0 || cycle + 1 === cycles) {
      await sleep(900);
      await checkpoint(`cycle-${cycle + 1}`, modelCount());
    }
  }

  for (const path of stackFiles) {
    openMs.push(await openFile(editor, path));
    modelPeak = Math.max(modelPeak, modelCount());
  }
  const stackedPeak = modelCount();
  await checkpoint("stacked-tabs", stackedPeak);

  const burstStart = performance.now();
  const burstTabs = editor.getOpenFiles().openFiles.length;
  for (let i = 0; i < burstTabs; i += 1) {
    editor.closeActiveTab();
  }
  await waitUntil(() => modelCount() === baseline, "rapid burst close all stacked tabs", 30_000);
  const burstCloseMs = Math.round(performance.now() - burstStart);
  await checkpoint("after-burst-close", modelCount());

  const agentFiles = stackFiles.slice(0, Math.min(12, stackFiles.length));
  let agentPeakTabs = 0;
  for (const path of agentFiles) {
    await editor.openAgentFile(path);
    await nextFrame();
    agentPeakTabs = Math.max(agentPeakTabs, editor.getOpenFiles().openFiles.length);
  }
  while (modelCount() > baseline) {
    closeMs.push(await closeCleanActive(editor));
  }
  await checkpoint("after-agent-eviction", modelCount());

  await openFile(editor, hugeFile);
  window.__stressPhase = "idle";
  const idleFrames = await scrollActiveEditor(2500);
  await closeCleanActive(editor);
  await sleep(300);

  const modelEnd = modelCount();
  await checkpoint("tabs-closed", modelEnd);

  window.__stressPhase = "settle";
  await waitMark("settle");

  editor.destroy();
  await sleep(100);
  await checkpoint("after-destroy", modelCount());

  const stats = {
    scenario: "devmode",
    cycles,
    fileRepeats: repeats,
    files: config.files.length,
    coreFiles: probeFiles.length,
    stackedPeak,
    burstTabs,
    burstCloseMs,
    agentFilesOpened: agentFiles.length,
    agentPeakTabs,
    modelBaseline: baseline,
    modelPeak,
    modelEnd,
    editCount,
    saveCount: saveMs.length,
    discardCount,
    diffCount: diffMs.length,
    openP95Ms: Math.round(quantile(openMs, 0.95)),
    closeP95Ms: Math.round(quantile(closeMs, 0.95)),
    saveP95Ms: Math.round(quantile(saveMs, 0.95)),
    diffP95Ms: Math.round(quantile(diffMs, 0.95)),
    openCount: openMs.length,
    closeCount: closeMs.length,
    idleFrameCount: idleFrames.count,
    idleFps: idleFrames.fps,
    idleWorstFps: idleFrames.worstFps,
    idleMaxFrameMs: idleFrames.maxFrameMs,
  };

  await window.stress.finish(stats);
}

void main().catch((err: unknown) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  console.error(message);
  window.stress.fail(message);
});
