import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";
import { getComposerVoiceMode, setComposerVoiceMode } from "../../state/composerVoiceModeState.js";
import { setDevModePreferences } from "../../state/devModePreferences.js";
import { createVoiceInput } from "./voiceInput.js";

(
  Module as unknown as { _extensions: Record<string, () => void> }
)._extensions[".css"] = () => {};
const moduleLoad = (Module as unknown as { _load: typeof Module._load })._load;
(Module as unknown as { _load: typeof Module._load })._load = function (
  request: string,
  parent: unknown,
  isMain: boolean,
) {
  if (request.includes("?raw")) return "";
  return moduleLoad.call(this, request, parent as Node.Module, isMain);
} as typeof Module._load;

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  SVGElement: dom.SVGElement,
  Node: dom.Node,
  requestAnimationFrame: (cb: FrameRequestCallback) =>
    setTimeout(() => cb(performance.now()), 0) as unknown as number,
  cancelAnimationFrame: clearTimeout,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  getComputedStyle: () =>
    ({ getPropertyValue: () => "" }) as unknown as typeof getComputedStyle,
});

type ViewT = typeof import("./TaskComposerView.js")["TaskComposerView"];
let TaskComposerView: ViewT;

test.before(async () => {
  ({ TaskComposerView } = await import("./TaskComposerView.js"));
});

const build = () => {
  const view = new TaskComposerView({
    className: "test",
    onPromptSubmit: () => {},
    onTextInput: () => {},
  } as unknown as ConstructorParameters<ViewT>[0]);
  document.body.append(view.root);
  return view;
};

test("exit voice mode with empty composer disables send", () => {
  const view = build();
  view.setSendEnabled(false);
  assert.equal(view.sendButton.disabled, true);

  view.setVoiceMode(true);
  assert.equal(view.sendButton.disabled, false, "mic must be pressable");

  view.setVoiceMode(false);
  assert.equal(
    view.sendButton.disabled,
    true,
    "empty composer after exiting voice mode must disable send",
  );
});

test("exit voice mode keeps send enabled when text survived", () => {
  const view = build();
  view.setVoiceMode(true);
  view.setPrompt("hello");
  view.setVoiceMode(false);
  assert.equal(view.sendButton.disabled, false);
});

test("exit voice mode mid-turn keeps the stop face enabled", () => {
  const view = build();
  view.setStopMode(true);
  view.setVoiceMode(true);
  view.setVoiceMode(false);
  assert.equal(view.sendButton.disabled, false, "stop must stay pressable");
});

test("setSendEnabled(false) mid-voice-mode keeps mic pressable", () => {
  const view = build();
  view.setVoiceMode(true);
  view.setSendEnabled(false);
  assert.equal(view.sendButton.disabled, false, "voice mode guards the mic");
});

test("voice mode and press-to-record use the saved macOS bindings", async () => {
  const previousBridge = window.jellybot;
  const calls: string[] = [];
  Object.assign(window, { jellybot: {
    platform: "darwin",
    setComposerVoiceMode: async () => {},
    onSpeechEvent: () => () => {},
    speechStart: async () => { calls.push("start"); },
    speechStop: async () => { calls.push("stop"); return { text: "" }; },
  } });
  setComposerVoiceMode(false, { persist: false });
  setDevModePreferences({ shortcuts: { mac: { "voice-mode": "Ctrl+Shift", "voice-record": "M" } } });
  const view = build();
  const voice = createVoiceInput({ composer: view, onSubmitText: () => {} });
  const press = (type: string, key: string, flags = {}) => {
    window.dispatchEvent(Object.assign(new dom.window.Event(type, { cancelable: true }), { key, ...flags }));
  };
  try {
    press("keydown", "Alt", { ctrlKey: true, altKey: true });
    press("keyup", "Alt", { ctrlKey: true });
    assert.equal(getComposerVoiceMode(), false);
    press("keydown", "Shift", { ctrlKey: true, shiftKey: true });
    press("keyup", "Shift", { ctrlKey: true });
    assert.equal(getComposerVoiceMode(), true);
    press("keydown", "v", { code: "KeyV" });
    press("keydown", "m", { code: "KeyM" });
    press("keyup", "v", { code: "KeyV" });
    assert.deepEqual(calls, ["start"]);
    press("keyup", "m", { code: "KeyM" });
    await Promise.resolve();
    assert.deepEqual(calls, ["start", "stop"]);
  } finally {
    voice.destroy();
    view.root.remove();
    setComposerVoiceMode(false, { persist: false });
    setDevModePreferences(undefined);
    Object.assign(window, { jellybot: previousBridge });
  }
});
