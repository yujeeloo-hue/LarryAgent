import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
(Module as unknown as { _extensions: Record<string, (module: { exports: unknown }) => void> })._extensions[".svg"] = module => {
  module.exports = "";
};
const originalLoad = Module._load;
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.includes("?raw")) return "";
  if (request.includes("?url")) return request.slice(0, request.indexOf("?url"));
  if (/\.webp(\?.*)?$/.test(request)) return request;
  if (/\.(svg|png|css)(\?.*)?$/.test(request)) return "";
  return originalLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  HTMLButtonElement: dom.HTMLButtonElement,
  HTMLInputElement: dom.HTMLInputElement,
  SVGElement: dom.SVGElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.window.Event,
  MutationObserver: dom.window.MutationObserver,
  ResizeObserver: class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  requestAnimationFrame: () => 1,
  cancelAnimationFrame: () => {},
});

const { CocoNetworkDevicesView } = require("./CocoNetworkDevicesView.js") as typeof import("./CocoNetworkDevicesView.js");
const { CocoView } = require("./CocoView.js") as typeof import("./CocoView.js");
import type { NetworkSnapshot } from "../../../../network/types.js";

function snapshot(over: Partial<NetworkSnapshot> = {}): NetworkSnapshot {
  return {
    enabled: true,
    selfShortId: "AAAAA",
    selfName: "Mac",
    peers: [
      { shortId: "K7M2Q", name: "Windows", platform: "win32", version: "1.7.4", online: true, restricted: false, blocked: false, lastSeen: 1 },
      { shortId: "ZZZZZ", name: "Other", platform: "darwin", version: "1.7.4", online: false, restricted: true, blocked: true, lastSeen: 2 },
    ],
    ...over,
  };
}

test("network devices page renders self, peers and switch states", () => {
  const calls: string[] = [];
  const view = new CocoNetworkDevicesView({
    setEnabled: enabled => calls.push(`enabled:${enabled}`),
    setBlocked: (shortId, blocked) => calls.push(`blocked:${shortId}:${blocked}`),
  });
  view.update(snapshot());

  const master = view.root.querySelector<HTMLInputElement>(".coco-network-master .library-switch")!;
  assert.equal(master.checked, true);
  const rows = view.root.querySelectorAll<HTMLElement>(".coco-network-list > li");
  assert.equal(rows.length, 2);
  assert.match(view.root.querySelector(".coco-network-self")!.textContent ?? "", /AAAAA/);
  const first = rows[0]!;
  assert.equal(first.dataset.shortId, "K7M2Q");
  assert.equal(first.querySelector<HTMLInputElement>(".library-switch")!.checked, true);
  assert.equal(first.querySelector(".coco-network-status.is-online")?.textContent, "Online");
  const second = rows[1]!;
  assert.equal(second.querySelector(".library-switch"), null);
  assert.equal(second.querySelector(".coco-network-status")?.textContent, "Offline");
  assert.equal(second.querySelector(".coco-network-note")?.textContent, "Other account");
  assert.ok(second.querySelector(".coco-network-lock svg"));

  master.checked = false;
  master.dispatchEvent(new dom.window.Event("change"));
  const allowedToggle = first.querySelector<HTMLInputElement>(".library-switch")!;
  allowedToggle.checked = false;
  allowedToggle.dispatchEvent(new dom.window.Event("change"));
  assert.deepEqual(calls, ["enabled:false", "blocked:K7M2Q:true"]);

  const next = snapshot();
  next.peers[0]!.blocked = true;
  view.update(next);
  const blocked = view.root.querySelector('[data-short-id="K7M2Q"]')!;
  assert.equal(blocked.querySelector(".coco-network-note")?.textContent, "Blocked");
  const blockedToggle = blocked.querySelector<HTMLInputElement>(".library-switch")!;
  assert.equal(blockedToggle.checked, false);
  blockedToggle.checked = true;
  blockedToggle.dispatchEvent(new dom.window.Event("change"));
  assert.equal(calls.at(-1), "blocked:K7M2Q:false");
  view.destroy();
});

test("network devices page shows the off hint and empty state", () => {
  const view = new CocoNetworkDevicesView({ setEnabled: () => {}, setBlocked: () => {} });
  view.update(snapshot({ enabled: false, peers: [] }));
  const status = view.root.querySelector<HTMLElement>(".coco-network-summary")!;
  assert.match(status.textContent ?? "", /Turn on networking/);
  assert.equal(view.root.querySelector<HTMLElement>(".coco-network-list")?.hidden, true);
  const empty = view.root.querySelector<HTMLElement>(".coco-network-empty")!;
  assert.equal(empty.hidden, false);
  assert.match(empty.textContent ?? "", /No other devices yet/);
  view.destroy();
});

test("network devices page shows relay disabled and connecting hints", () => {
  const view = new CocoNetworkDevicesView({ setEnabled: () => {}, setBlocked: () => {} });
  view.update(snapshot({ enabled: true, relayEnabled: false, peers: [] }));
  const status = view.root.querySelector<HTMLElement>(".coco-network-summary")!;
  assert.match(status.textContent ?? "", /Enable Remote Relay/);
  view.update(snapshot({ enabled: true, relayEnabled: true, relayConnected: false, peers: [] }));
  assert.match(status.textContent ?? "", /Connecting to Remote Relay/);
  view.update(snapshot({ enabled: true, relayEnabled: true, relayConnected: true, peers: [] }));
  assert.match(status.textContent ?? "", /devices on the same relay that use your account/);
  view.destroy();
});

test("Co.Network displays configured CoCo avatars and falls back to the default device icon when unset", () => {
  const view = new CocoNetworkDevicesView({ setEnabled: () => {}, setBlocked: () => {} });
  const customDataUrl = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
  view.update(snapshot({
    selfAvatar: { presetId: "woman-light" },
    peers: [
      { shortId: "K7M2Q", name: "Windows", platform: "win32", version: "1.7.4", online: true, restricted: false, blocked: false, lastSeen: 1, avatar: { dataUrl: customDataUrl } },
      { shortId: "ZZZZZ", name: "Plain", platform: "darwin", version: "1.7.4", online: true, restricted: false, blocked: false, lastSeen: 2 },
    ],
  }));

  const selfImg = view.root.querySelector<HTMLImageElement>(".coco-network-self .coco-network-device-avatar img");
  assert.ok(selfImg);
  assert.match(selfImg.src, /woman-light\.webp$/);
  assert.equal(view.root.querySelector(".coco-network-self .coco-network-device-icon"), null);

  const peerWithAvatar = view.root.querySelector('[data-short-id="K7M2Q"]')!;
  const peerImg = peerWithAvatar.querySelector<HTMLImageElement>(".coco-network-device-avatar img");
  assert.ok(peerImg);
  assert.equal(peerImg.src, customDataUrl);
  assert.equal(peerWithAvatar.querySelector(".coco-network-device-icon"), null);

  const peerWithoutAvatar = view.root.querySelector('[data-short-id="ZZZZZ"]')!;
  assert.equal(peerWithoutAvatar.querySelector(".coco-network-device-avatar"), null);
  assert.ok(peerWithoutAvatar.querySelector(".coco-network-device-icon"));

  view.update(snapshot({ selfAvatar: undefined, peers: [] }));
  assert.equal(view.root.querySelector(".coco-network-self .coco-network-device-avatar"), null);
  assert.ok(view.root.querySelector(".coco-network-self .coco-network-device-icon"));
  view.destroy();
});

test("CoCo navigation exposes the Co.Network page with the CoCo network artwork", () => {
  const noop = () => {};
  const view = new CocoView({
    command: async () => {},
    act: noop,
    focusComposer: noop,
    deleteSchedule: noop,
    enable: async () => {},
    retry: noop,
    sessionSelect: noop,
    teammateSessionSelect: noop,
    reportsViewed: noop,
  });
  view.showEnabled();
  const item = view.frame.querySelector<HTMLElement>('[data-page="network"]');
  assert.ok(item, "nav item exists");
  assert.equal((item.textContent ?? "").trim(), "Co.Network");
  const icon = item.querySelector("img");
  assert.match(icon?.getAttribute("src") ?? "", /\/coco\/network\.svg$/);
  assert.equal(icon?.getAttribute("width"), "17");
  view.destroy();
});
