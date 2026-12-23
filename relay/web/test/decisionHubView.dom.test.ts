import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  HTMLInputElement: dom.HTMLInputElement,
  HTMLSelectElement: dom.HTMLSelectElement,
  HTMLButtonElement: dom.HTMLButtonElement,
  Event: dom.Event,
  KeyboardEvent: dom.KeyboardEvent,
  MouseEvent: dom.MouseEvent,
  Node: dom.Node,
  CSS: { escape: (value: string) => value.replace(/["\\]/g, "\\$&") },
});

const { DecisionHubController } = await import("../src/DecisionHubController.js");
const {
  buildDeviceDecisionCard,
  openAddDecisionModelDialog,
  renderDecisionHubView,
  repaintDecisionHubCard,
} = await import("../src/DecisionHubView.js");

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test("DecisionHubView adds, edits, previews device push, confirms replace, and repaints", async () => {
  const profiles = [
    {
      id: "d1",
      name: "Jev",
      config: { baseUrl: "https://openrouter.ai/api", modelId: "typesafe/jev-1.14" },
      apiKeyConfigured: true,
      createdAt: 1,
    },
  ];
  let deviceModel: { name: string; baseUrl: string; modelId: string; apiKeyConfigured: boolean } | null = {
    name: "Liquid",
    baseUrl: "https://openrouter.ai/api/v1",
    modelId: "liquid/d1.2",
    apiKeyConfigured: true,
  };
  let pushedProfileId = "";
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const path = String(url).replace(/^.*\/api\/console\/decision-hub/, "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
    if (method === "GET" && path === "") return ok({ profiles, deviceProfileIds: {} });
    if (method === "POST" && path === "/profiles") {
      const incoming = (body.profiles as Array<{ name: string; config: { baseUrl: string; modelId: string; apiProtocol?: "auto" | "systemone" | "gemini"; apiKey: string } }>)[0]!;
      profiles.push({
        id: `d${profiles.length + 1}`,
        name: incoming.name,
        config: {
          baseUrl: incoming.config.baseUrl,
          modelId: incoming.config.modelId,
          ...(incoming.config.apiProtocol ? { apiProtocol: incoming.config.apiProtocol } : {}),
        },
        apiKeyConfigured: incoming.config.apiKey.length > 0,
        createdAt: profiles.length + 1,
      });
      return ok({ profiles, deviceProfileIds: {} });
    }
    if (method === "GET" && path === "/devices/dev-1/sync-preview") {
      return ok({
        deviceOnline: true,
        supportsSync: true,
        hubProfiles: profiles.map((p) => ({ ...p, match: "add" })),
        deviceModel: deviceModel ? { ...deviceModel, match: "add" } : null,
        snapshot: { profiles, deviceProfileIds: {} },
      });
    }
    if (method === "POST" && path === "/devices/dev-1/push") {
      pushedProfileId = String(body.profileId ?? "");
      const found = profiles.find((p) => p.id === pushedProfileId)!;
      deviceModel = { name: found.name, baseUrl: found.config.baseUrl, modelId: found.config.modelId, apiKeyConfigured: true };
      return ok({ action: "overwritten", profileId: pushedProfileId, snapshot: { profiles, deviceProfileIds: { "dev-1": [pushedProfileId] } } });
    }
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  }) as typeof fetch;

  try {
    document.body.replaceChildren();
    const controller = new DecisionHubController({
      apiBase: () => "/",
      sessionToken: () => "tok",
      devices: () => [{ deviceId: "dev-1", name: "Workstation", online: true }],
    });
    await controller.refresh();

    const host = document.createElement("div");
    const buildCard = () => {
      const card = document.createElement("div");
      card.className = "card token-hub-card decision-hub-card";
      card.append(renderDecisionHubView(controller));
      return card;
    };
    host.append(buildCard());
    document.body.append(host);

    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Device"]')!;
    for (const option of select.querySelectorAll("option")) {
      if (option.value === "dev-1") option.setAttribute("selected", "");
      else option.removeAttribute("selected");
    }
    select.dispatchEvent(new Event("change"));
    await flush();
    await flush();

    const sendBtn = host.querySelector<HTMLButtonElement>('[data-decision-focus="send"]')!;
    assert.equal(sendBtn.textContent, "Replace");
    sendBtn.click();
    const confirmBtn = document.querySelector<HTMLButtonElement>(".th-device-confirm-submit")!;
    assert.equal(confirmBtn.textContent, "Replace");
    confirmBtn.click();
    await flush();
    await flush();
    assert.equal(pushedProfileId, "d1");

    openAddDecisionModelDialog(controller);
    const dialog = document.querySelector<HTMLElement>('[aria-label="Add decision model"]')!;
    const setInput = (label: string, value: string) => {
      const input = dialog.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
      input.value = value;
      input.dispatchEvent(new Event("input"));
    };
    setInput("Name", "Local Jev");
    setInput("Model ID", "gemini-decision-2");
    setInput("Base URL", "http://127.0.0.1:8080/v1beta");
    const protoSelect = dialog.querySelector<HTMLSelectElement>('select[aria-label="API protocol"]')!;
    for (const option of protoSelect.querySelectorAll("option")) {
      if (option.value === "gemini") option.setAttribute("selected", "");
      else option.removeAttribute("selected");
    }
    protoSelect.dispatchEvent(new Event("change"));
    [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Add model")!.click();
    await flush();
    assert.equal(controller.getSnapshot().profiles.length, 2);
    assert.equal(controller.getSnapshot().profiles[1]!.config.apiProtocol, "gemini");

    const card = buildDeviceDecisionCard("dev-1", "Workstation", true, controller);
    assert.match(card.textContent ?? "", /Decision Model/);
    assert.match(card.textContent ?? "", /typesafe\/jev-1\.14/);
    assert.equal(repaintDecisionHubCard(host, buildCard), true);
  } finally {
    globalThis.fetch = origFetch;
    document.body.replaceChildren();
  }
});
