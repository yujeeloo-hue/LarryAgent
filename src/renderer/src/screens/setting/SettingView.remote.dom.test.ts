import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { test } from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("?raw")) return "";
  if (request.includes("?url")) return request.slice(0, request.indexOf("?url"));
  return originalLoad.call(this, request, parent, isMain);
};

test("Remote Control keeps connection settings and memory sync in distinct groups", async () => {
  const dom = parseHTML("<!doctype html><html><body></body></html>");
  Object.assign(globalThis, { document: dom.document, window: dom.window, requestAnimationFrame: () => 0 });
  Object.assign(dom.window, { jellybot: { onRemoteStatus: () => () => {} } });
  const { SettingView } = await import("./SettingView.js");
  const card = new SettingView("remote").root.querySelector('[data-card="remote"]')!;
  for (const name of ["remoteEnabled", "remoteServerUrl", "remoteApiKey", "remoteDeviceName"]) {
    assert.ok(card.querySelector(`input[name="${name}"]`));
  }
  const memorySync = card.querySelector(".setting-memory-sync")!;
  for (const name of ["memorySyncEnabled", "memorySyncArchive", "memorySyncDocs"]) {
    assert.ok(memorySync.querySelector(`input[name="${name}"]`));
  }
  assert.match(memorySync.textContent!, /Sync now.*Full resync/);
  const connect = [...card.querySelectorAll("button")].find((button) => button.textContent === "Reconnect")!;
  assert.equal(connect.closest(".setting-memory-sync"), null);
  assert.equal(card.querySelector(".setting-remote-hint"), null);
  assert.doesNotMatch(
    readFileSync(new URL("./SettingView.ts", import.meta.url), "utf8"),
    /deployRelay|onRelayDeployProgress|setting-deploy/,
  );
});
