import assert from "node:assert/strict";
import Module from "node:module";
import { before, describe, it } from "node:test";
import { parseHTML } from "linkedom";

(
  Module as unknown as { _extensions: Record<string, () => void> }
)._extensions[".css"] = () => {};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, { document: dom.document, window: dom.window, Node: dom.Node });

type ViewT = typeof import("./EffortSegView.js");
let EffortSegView: ViewT["EffortSegView"];
let effortLevelsForProvider: ViewT["effortLevelsForProvider"];
let effortLevelShort: ViewT["effortLevelShort"];

before(async () => {
  ({ EffortSegView, effortLevelsForProvider, effortLevelShort } = await import(
    "./EffortSegView.js"
  ));
});

function harness() {
  const picks: string[] = [];
  const seg = new EffortSegView({ onSelect: (level) => picks.push(level) });
  doc().append(seg.root);
  return { seg, picks };
}

function doc(): HTMLElement {
  return dom.document.body as unknown as HTMLElement;
}

function labels(root: HTMLElement): string[] {
  return [...root.querySelectorAll("button")].map(
    (button) => button.textContent ?? "",
  );
}

describe("EffortSegView dynamic levels", () => {
  it("renders every level a provider offers and pins the count for CSS", () => {
    const { seg } = harness();
    const effective = seg.setLevels([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    assert.equal(effective, "low");
    assert.deepEqual(labels(seg.root), ["LOW", "MED", "HIGH", "XHIGH", "MAX"]);
    assert.equal(seg.root.style.getPropertyValue("--effort-count"), "5");
    assert.equal(seg.root.dataset.count, "5");
    assert.notEqual(seg.root.style.getPropertyValue("--effort-stop-min"), "");
    assert.deepEqual(seg.getLevels(), ["low", "medium", "high", "xhigh", "max"]);
  });

  it("clamps the stored level to the nearest offered stop and reports it", () => {
    const { seg } = harness();
    seg.setLevel("max");
    assert.equal(seg.setLevels(["low", "high", "max"]), "max");
    seg.setLevel("medium");
    assert.equal(seg.setLevels(["low", "high", "max"]), "high");
    seg.setLevel("off");
    assert.equal(seg.setLevels(["low", "high"]), "low");
  });

  it("moves the thumb to the clamped index", () => {
    const { seg } = harness();
    const thumb = seg.root.querySelector<HTMLElement>(".effort-seg-thumb")!;
    seg.setLevels(["low", "high", "max"]);
    seg.setLevel("high");
    assert.equal(thumb.style.getPropertyValue("--i"), "1");
    assert.equal(seg.root.dataset.level, "high");
    seg.setLevel("max");
    assert.equal(thumb.style.getPropertyValue("--i"), "2");
    assert.equal(seg.root.classList.contains("is-gold"), true);
  });

  it("hides itself when a provider exposes a single stop", () => {
    const { seg } = harness();
    seg.setLevels(["max"]);
    assert.equal(seg.root.hidden, true);
    seg.setLevels(["off", "max"]);
    assert.equal(seg.root.hidden, false);
    assert.deepEqual(labels(seg.root), ["OFF", "MAX"]);
  });

  it("keeps buttons disabled across a re-render", () => {
    const { seg } = harness();
    seg.setDisabled(true);
    seg.setLevels(["low", "high"]).valueOf();
    for (const button of seg.root.querySelectorAll("button")) {
      assert.equal(button.disabled, true);
    }
  });

  it("maps provider hosts to their documented ladders", () => {
    assert.deepEqual(
      effortLevelsForProvider("https://api.minimax.cn/v1", "MiniMax-M4"),
      ["low", "medium", "high", "xhigh", "max"],
    );
    assert.deepEqual(
      effortLevelsForProvider("https://api.deepseek.com/v1", "deepseek-flash"),
      ["off", "low", "high", "max"],
    );
    assert.deepEqual(
      effortLevelsForProvider("https://api.z.ai/api/paas/v4", "glm-5.4"),
      ["low", "high", "max"],
    );
    assert.deepEqual(
      effortLevelsForProvider("https://generativelanguage.googleapis.com/v1beta", "gemini-4-neon"),
      ["low", "medium", "high", "xhigh"],
    );
    assert.equal(effortLevelShort("xhigh"), "XHIGH");
  });
});
