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

const { ImageGenHubController } = await import("../src/ImageGenHubController.js");
const {
  buildDeviceImageGenCard,
  renderImageGenHubView,
  repaintImageGenHubCard,
} = await import("../src/ImageGenHubView.js");

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test("ImageGenHubView toggles OpenAI options for Gemini protocol and supports activating a device image model", async () => {
  const profiles = [
    {
      id: "ig1",
      name: "CogView",
      config: {
        baseUrl: "https://open.bigmodel.cn/api/paas/v4",
        modelId: "cogview-4-250304",
        apiProtocol: "openai_images" as const,
        rawEndpoint: false,
        watermark: false,
        imageInput: "base64" as const,
      },
      apiKeyConfigured: true,
      createdAt: 1,
    },
  ];
  let activeProviderId = "dev-ig-1";
  const deviceProviders = () => [
    {
      id: "dev-ig-1",
      name: "CogView",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      modelId: "cogview-4-250304",
      apiProtocol: "openai_images" as const,
      rawEndpoint: false,
      active: activeProviderId === "dev-ig-1",
      apiKeyConfigured: true,
      match: "overwrite" as const,
    },
    {
      id: "dev-ig-2",
      name: "Gemini Image",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      modelId: "gemini-2.5-flash-image",
      apiProtocol: "gemini" as const,
      rawEndpoint: false,
      active: activeProviderId === "dev-ig-2",
      apiKeyConfigured: true,
      match: "add" as const,
    },
  ];

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const path = String(url).replace(/^.*\/api\/console\/image-gen-hub/, "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
    if (method === "GET" && path === "") return ok({ profiles, deviceProfileIds: {} });
    if (method === "GET" && path === "/devices/dev-1/sync-preview") {
      return ok({
        deviceOnline: true,
        supportsSync: true,
        activeProviderId,
        hubProfiles: profiles.map((p) => ({ ...p, match: "overwrite" })),
        deviceProviders: deviceProviders(),
        snapshot: { profiles, deviceProfileIds: {} },
      });
    }
    if (method === "POST" && path === "/devices/dev-1/set-active") {
      activeProviderId = String(body.deviceProviderId ?? "");
      return ok({ activeProviderId, snapshot: { profiles, deviceProfileIds: {} } });
    }
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  }) as typeof fetch;

  try {
    document.body.replaceChildren();
    const controller = new ImageGenHubController({
      apiBase: () => "/",
      sessionToken: () => "tok",
      devices: () => [{ deviceId: "dev-1", name: "Studio", online: true }],
    });
    await controller.refresh();

    const host = document.createElement("div");
    const buildCard = () => {
      const card = document.createElement("div");
      card.className = "card token-hub-card imagegen-hub-card";
      card.append(renderImageGenHubView(controller));
      return card;
    };
    host.append(buildCard());
    document.body.append(host);

    const openAiBlock = host.querySelector<HTMLElement>(".ig-openai-options")!;
    assert.equal(openAiBlock.hidden, false);
    const protocol = host.querySelector<HTMLSelectElement>('select[aria-label="API protocol"]')!;
    for (const option of protocol.querySelectorAll("option")) {
      if (option.value === "gemini") option.setAttribute("selected", "");
      else option.removeAttribute("selected");
    }
    protocol.dispatchEvent(new Event("change"));
    assert.equal(openAiBlock.hidden, true);
    assert.match(host.querySelector(".ig-endpoint-hint")?.textContent ?? "", /generateContent/);

    await controller.loadDeviceSyncPreview("dev-1");
    const deviceCard = buildDeviceImageGenCard("dev-1", "Studio", true, controller);
    const activateBtn = deviceCard.querySelector<HTMLButtonElement>('[data-provider-action="activate"]')!;
    assert.equal(activateBtn.getAttribute("aria-label"), "Set active: Gemini Image");
    activateBtn.click();
    await flush();
    await flush();
    assert.equal(activeProviderId, "dev-ig-2");
    assert.equal(repaintImageGenHubCard(host, buildCard), true);
  } finally {
    globalThis.fetch = origFetch;
    document.body.replaceChildren();
  }
});
