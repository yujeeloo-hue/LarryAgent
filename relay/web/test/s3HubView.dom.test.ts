import { parseHTML } from "linkedom";
import test from "node:test";
import assert from "node:assert/strict";

const dom = parseHTML("<!doctype html><html><body></body></html>");
(Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
}));
(dom.window as unknown as { alert: (message?: string) => void }).alert = () => {};

const { S3HubController } = await import("../src/S3HubController.js");
const {
  buildDeviceS3Card,
  openAddProfileDialog,
  renderS3HubView,
  repaintDeviceS3Card,
  repaintS3HubCard,
} = await import("../src/S3HubView.js");

type Config = {
  provider: "amazon" | "tencent" | "azure" | "gcs" | "firebase" | "volcengine";
  region: string;
  bucket: string;
  accessKeyId: string;
  endpoint?: string;
  keyPrefix?: string;
  urlMode: "presigned" | "public";
  enabled: boolean;
};
type ServerProfile = { id: string; name: string; config: Config; secretConfigured: boolean; createdAt: number };

const HUB_SECRET = "hub-secret-access-key";
const COS_SECRET = "cos-secret-access-key";
const DEVICE_SECRET = "device-secret-access-key";

const server = {
  profiles: [
    {
      id: "p1",
      name: "Hub Attachments",
      config: {
        provider: "amazon", region: "us-east-1", bucket: "hub-bucket", accessKeyId: "AKIDHUB",
        keyPrefix: "attachments/", urlMode: "presigned", enabled: true,
      },
      secretConfigured: true,
      createdAt: 1,
    },
    {
      id: "p2",
      name: "Tencent COS",
      config: {
        provider: "tencent", region: "ap-guangzhou", bucket: "cos-bucket", accessKeyId: "AKIDCOS",
        urlMode: "public", enabled: false,
      },
      secretConfigured: true,
      createdAt: 2,
    },
  ] as ServerProfile[],
  secrets: { p1: HUB_SECRET, p2: COS_SECRET } as Record<string, string>,
  deviceStorage: {
    provider: "amazon", region: "us-east-1", bucket: "device-bucket", accessKeyId: "AKIDDEV",
    urlMode: "presigned", enabled: true, secretAccessKey: DEVICE_SECRET,
  } as (Config & { secretAccessKey: string }) | null,
  deviceProfileIds: {} as Record<string, string[]>,
};

function targetKey(config: Config): string {
  return [
    config.provider,
    config.provider === "azure"
      ? config.accessKeyId.toLowerCase()
      : config.provider === "gcs" || config.provider === "firebase"
        ? ""
        : config.region.toLowerCase(),
    config.bucket.toLowerCase(),
    (config.endpoint ?? "").toLowerCase(),
  ].join("\0");
}

function stripSecret(config: Config & { secretAccessKey?: string }): Config {
  const { secretAccessKey: _secret, ...rest } = config;
  return { ...rest };
}

function snapshot(): { profiles: ServerProfile[]; deviceProfileIds: Record<string, string[]> } {
  return { profiles: server.profiles.map((profile) => ({ ...profile, config: { ...profile.config } })), deviceProfileIds: { ...server.deviceProfileIds } };
}

function publicDeviceStorage(): (Config & { secretConfigured: boolean }) | null {
  if (!server.deviceStorage) return null;
  const { secretAccessKey, ...rest } = server.deviceStorage;
  return { ...rest, secretConfigured: secretAccessKey !== "" };
}

function preview(): unknown {
  const storage = publicDeviceStorage();
  return {
    deviceOnline: true,
    supportsSync: true,
    hubProfiles: server.profiles.map((profile) => ({
      ...profile,
      match: storage && targetKey(profile.config) === targetKey(storage) ? "overwrite" : "add",
    })),
    deviceStorage: storage
      ? { ...storage, match: server.profiles.some((profile) => targetKey(profile.config) === targetKey(storage)) ? "overwrite" : "add" }
      : null,
    snapshot: snapshot(),
  };
}

const requests: Array<{ method: string; path: string; body: Record<string, unknown> | null }> = [];

function respond(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

globalThis.fetch = (async (url: string, init?: RequestInit): Promise<Response> => {
  const path = String(url).replace(/^.*\/api\/console\/s3-hub/, "");
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
  requests.push({ method, path, body });
  if (method === "GET" && path === "") return respond(200, snapshot());
  if (method === "POST" && path === "/profiles") {
    const input = (body?.profiles as Array<{ name: string; config: Config & { secretAccessKey: string } }>)[0]!;
    const id = `p${server.profiles.length + 1}`;
    server.profiles.push({ id, name: input.name, config: stripSecret(input.config), secretConfigured: true, createdAt: server.profiles.length + 1 });
    server.secrets[id] = input.config.secretAccessKey;
    return respond(200, snapshot());
  }
  if (path.startsWith("/profiles/")) {
    const id = decodeURIComponent(path.slice("/profiles/".length));
    const profile = server.profiles.find((item) => item.id === id);
    if (!profile) return respond(404, { error: "Profile not found." });
    if (method === "PATCH") {
      if (typeof body?.name === "string") profile.name = body.name;
      if (body?.config) {
        const incoming = body.config as Config & { secretAccessKey?: string };
        profile.config = stripSecret(incoming);
        if (incoming.secretAccessKey) server.secrets[id] = incoming.secretAccessKey;
      }
      return respond(200, snapshot());
    }
    if (method === "DELETE") {
      server.profiles = server.profiles.filter((item) => item.id !== id);
      return respond(200, snapshot());
    }
  }
  if (method === "GET" && path.endsWith("/sync-preview")) return respond(200, preview());
  if (method === "POST" && path.endsWith("/push")) {
    const profile = server.profiles.find((item) => item.id === body?.profileId);
    if (!profile) return respond(404, { error: "Profile not found." });
    const action = server.deviceStorage ? "overwritten" : "added";
    server.deviceStorage = { ...profile.config, secretAccessKey: server.secrets[profile.id] ?? "" };
    server.deviceProfileIds["dev-1"] = [profile.id];
    return respond(200, { action, profileId: profile.id, snapshot: snapshot() });
  }
  if (method === "POST" && path.endsWith("/pull")) {
    if (!server.deviceStorage) return respond(409, { error: "device_storage_not_configured", detail: "object storage is not configured on this device" });
    const storage = server.deviceStorage;
    const existing = server.profiles.find((profile) => targetKey(profile.config) === targetKey(storage));
    let id: string;
    let action: "added" | "overwritten";
    if (existing) {
      existing.config = stripSecret(storage);
      server.secrets[existing.id] = storage.secretAccessKey;
      id = existing.id;
      action = "overwritten";
    } else {
      id = `p${server.profiles.length + 1}`;
      server.profiles.push({
        id,
        name: typeof body?.name === "string" && body.name ? body.name : storage.bucket,
        config: stripSecret(storage),
        secretConfigured: storage.secretAccessKey !== "",
        createdAt: server.profiles.length + 1,
      });
      server.secrets[id] = storage.secretAccessKey;
      action = "added";
    }
    server.deviceProfileIds["dev-1"] = [id];
    return respond(200, { action, profileId: id, snapshot: snapshot() });
  }
  if (method === "POST" && path.endsWith("/remove")) {
    const removed = server.deviceStorage !== null;
    server.deviceStorage = null;
    return respond(200, { removed, snapshot: snapshot() });
  }
  return respond(404, { error: "not_found" });
}) as typeof fetch;

const devices = [
  { deviceId: "dev-1", name: "Studio Mac", online: true },
  { deviceId: "dev-2", name: "Offline PC", online: false },
];

async function flush(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function resetServer(): void {
  server.profiles = [
    {
      id: "p1", name: "Hub Attachments",
      config: {
        provider: "amazon", region: "us-east-1", bucket: "hub-bucket", accessKeyId: "AKIDHUB",
        keyPrefix: "attachments/", urlMode: "presigned", enabled: true,
      },
      secretConfigured: true, createdAt: 1,
    },
    {
      id: "p2", name: "Tencent COS",
      config: {
        provider: "tencent", region: "ap-guangzhou", bucket: "cos-bucket", accessKeyId: "AKIDCOS",
        urlMode: "public", enabled: false,
      },
      secretConfigured: true, createdAt: 2,
    },
  ];
  server.secrets = { p1: HUB_SECRET, p2: COS_SECRET };
  server.deviceStorage = {
    provider: "amazon", region: "us-east-1", bucket: "device-bucket", accessKeyId: "AKIDDEV",
    urlMode: "presigned", enabled: true, secretAccessKey: DEVICE_SECRET,
  };
  server.deviceProfileIds = {};
  requests.length = 0;
}

async function readyController(): Promise<InstanceType<typeof S3HubController>> {
  const controller = new S3HubController({ apiBase: () => "/", sessionToken: () => "token", devices: () => devices });
  await controller.refresh();
  return controller;
}

function mountHub(controller: InstanceType<typeof S3HubController>): HTMLElement {
  const container = document.createElement("div");
  container.className = "card token-hub-card s3-hub-card";
  document.body.append(container);
  const rerender = () => { container.replaceChildren(renderS3HubView(controller)); };
  controller.subscribe((change) => { if (change === "profiles") rerender(); });
  rerender();
  return container;
}

function byLabel(root: ParentNode, label: string): HTMLInputElement {
  const node = root.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  assert.ok(node, `input ${label} exists`);
  return node;
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const node = Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent?.trim() === text);
  assert.ok(node, `button "${text}" exists`);
  return node;
}

function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new dom.window.Event("input"));
}

function choose(select: HTMLSelectElement, value: string): void {
  for (const option of Array.from(select.querySelectorAll("option"))) {
    if (option.value === value) option.setAttribute("selected", "");
    else option.removeAttribute("selected");
  }
  select.dispatchEvent(new dom.window.Event("change"));
}

function lastRequest(method: string, path: string): { method: string; path: string; body: Record<string, unknown> | null } {
  const found = [...requests].reverse().find((request) => request.method === method && request.path === path);
  assert.ok(found, `${method} ${path} was requested`);
  return found;
}

test("hub view lists profiles and never shows the stored secret", async () => {
  resetServer();
  const controller = await readyController();
  const container = mountHub(controller);
  try {
    const rows = container.querySelectorAll(".th-provider-row");
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.getAttribute("aria-selected"), "true");
    assert.equal(rows[1]!.getAttribute("aria-selected"), "false");
    assert.match(rows[1]!.textContent ?? "", /Tencent COS/);

    const secret = byLabel(container, "Secret access key");
    assert.equal(secret.type, "password");
    assert.equal(secret.value, "");
    assert.match(secret.getAttribute("placeholder") ?? "", /leave blank to keep/);
    assert.equal((container.textContent ?? "").includes(HUB_SECRET), false);
    assert.equal(byLabel(container, "Bucket").value, "hub-bucket");
    assert.equal(buttonByText(container, "Save changes").disabled, true);

    rows[1]!.click();
    assert.equal(container.querySelectorAll(".th-provider-row")[1]!.getAttribute("aria-selected"), "true");
    assert.equal(byLabel(container, "Bucket").value, "cos-bucket");
  } finally {
    container.remove();
  }
});

test("hub detail saves edits with a blank secret and sends the profile to a device", async () => {
  resetServer();
  const controller = await readyController();
  const container = mountHub(controller);
  try {
    type(byLabel(container, "Bucket"), "hub-bucket-v2");
    const save = buttonByText(container, "Save changes");
    assert.equal(save.disabled, false);
    assert.match(container.querySelector(".th-detail-save-state")?.textContent ?? "", /Unsaved changes/);
    save.click();
    await flush();

    const patch = lastRequest("PATCH", "/profiles/p1");
    assert.equal((patch.body?.config as { bucket: string; secretAccessKey: string }).bucket, "hub-bucket-v2");
    assert.equal((patch.body?.config as { secretAccessKey: string }).secretAccessKey, "");
    assert.equal(server.secrets.p1, HUB_SECRET, "blank secret keeps the stored one");
    assert.equal(byLabel(container, "Bucket").value, "hub-bucket-v2");
    assert.equal(buttonByText(container, "Save changes").disabled, true);

    const deviceSelect = container.querySelector<HTMLSelectElement>("select[aria-label=\"Device\"]")!;
    assert.match(deviceSelect.textContent ?? "", /Offline PC \(offline\)/);
    assert.equal(buttonByText(container, "Send").disabled, true);
    choose(deviceSelect, "dev-1");
    await flush();

    const send = buttonByText(container, "Replace");
    assert.equal(send.disabled, false);
    assert.match(container.querySelector(".s3-send-status")?.textContent ?? "", /currently uses device-bucket/);
    send.click();
    const confirmDialog = document.querySelector<HTMLElement>(".th-device-dialog")!;
    assert.match(confirmDialog.textContent ?? "", /Replace storage settings\?/);
    buttonByText(confirmDialog, "Replace").click();
    await flush();

    assert.deepEqual(lastRequest("POST", "/devices/dev-1/push").body, { profileId: "p1" });
    assert.equal(server.deviceStorage?.bucket, "hub-bucket-v2");
    assert.equal(server.deviceStorage?.secretAccessKey, HUB_SECRET);
    assert.equal(buttonByText(container, "Sent").disabled, true);
    assert.match(container.querySelector(".s3-send-status")?.textContent ?? "", /Updated Hub Attachments/);
  } finally {
    container.remove();
  }
});

test("add dialog validates required fields before posting", async () => {
  resetServer();
  const controller = await readyController();
  try {
    openAddProfileDialog(controller);
    const dialog = document.querySelector<HTMLElement>(".th-dialog")!;
    buttonByText(dialog, "Add profile").click();
    assert.match(dialog.querySelector(".th-inline-error")?.textContent ?? "", /Profile name is required/);
    assert.equal(requests.some((request) => request.method === "POST" && request.path === "/profiles"), false);

    type(byLabel(dialog, "Profile name"), "Hub Attachments");
    buttonByText(dialog, "Add profile").click();
    assert.match(dialog.querySelector(".th-inline-error")?.textContent ?? "", /already exists/);

    type(byLabel(dialog, "Profile name"), "Archive");
    type(byLabel(dialog, "Region"), "eu-west-1");
    type(byLabel(dialog, "Bucket"), "archive-bucket");
    type(byLabel(dialog, "Access key ID"), "AKIDARCHIVE");
    buttonByText(dialog, "Add profile").click();
    assert.match(dialog.querySelector(".th-inline-error")?.textContent ?? "", /Secret access key is required/);

    type(byLabel(dialog, "Secret access key"), "archive-secret");
    buttonByText(dialog, "Add profile").click();
    await flush();

    const created = lastRequest("POST", "/profiles").body?.profiles as Array<{ name: string; config: { bucket: string; secretAccessKey: string } }>;
    assert.equal(created[0]!.name, "Archive");
    assert.equal(created[0]!.config.bucket, "archive-bucket");
    assert.equal(created[0]!.config.secretAccessKey, "archive-secret");
    assert.equal(document.querySelector(".th-dialog"), null, "dialog closes on success");
    assert.equal(controller.getSnapshot().selectedProfileId, "p3");
  } finally {
    document.querySelector(".th-overlay")?.remove();
  }
});

test("add dialog supports Azure Blob Storage without requiring a region", async () => {
  resetServer();
  const controller = await readyController();
  try {
    openAddProfileDialog(controller);
    const dialog = document.querySelector<HTMLElement>(".th-dialog")!;
    const provider = dialog.querySelector<HTMLSelectElement>('select[aria-label="Provider"]')!;
    choose(provider, "azure");

    type(byLabel(dialog, "Profile name"), "Azure Blobs");
    type(byLabel(dialog, "Container"), "images");
    type(byLabel(dialog, "Storage account"), "mystorageacct");
    type(byLabel(dialog, "Secret access key"), "azure-account-key");
    buttonByText(dialog, "Add profile").click();
    await flush();

    const created = lastRequest("POST", "/profiles").body?.profiles as Array<{
      name: string;
      config: { provider: string; region: string; bucket: string; accessKeyId: string };
    }>;
    assert.equal(created[0]!.name, "Azure Blobs");
    assert.equal(created[0]!.config.provider, "azure");
    assert.equal(created[0]!.config.region, "");
    assert.equal(created[0]!.config.bucket, "images");
    assert.equal(created[0]!.config.accessKeyId, "mystorageacct");
    assert.equal(document.querySelector(".th-dialog"), null, "dialog closes on success");
  } finally {
    document.querySelector(".th-overlay")?.remove();
  }
});

test("add dialog supports Google Cloud Storage and Firebase Storage without requiring a region", async () => {
  resetServer();
  const controller = await readyController();
  try {
    openAddProfileDialog(controller);
    const dialog = document.querySelector<HTMLElement>(".th-dialog")!;
    const provider = dialog.querySelector<HTMLSelectElement>('select[aria-label="Provider"]')!;
    choose(provider, "firebase");

    type(byLabel(dialog, "Profile name"), "Firebase Media");
    type(byLabel(dialog, "Bucket"), "my-app.firebasestorage.app");
    type(byLabel(dialog, "Access key / Service account"), "sa@my-app.iam.gserviceaccount.com");
    type(byLabel(dialog, "Secret access key"), "{\"type\":\"service_account\"}");
    buttonByText(dialog, "Add profile").click();
    await flush();

    const created = lastRequest("POST", "/profiles").body?.profiles as Array<{
      name: string;
      config: { provider: string; region: string; bucket: string; accessKeyId: string };
    }>;
    assert.equal(created[0]!.name, "Firebase Media");
    assert.equal(created[0]!.config.provider, "firebase");
    assert.equal(created[0]!.config.region, "");
    assert.equal(created[0]!.config.bucket, "my-app.firebasestorage.app");
    assert.equal(document.querySelector(".th-dialog"), null, "dialog closes on success");
  } finally {
    document.querySelector(".th-overlay")?.remove();
  }
});

test("device card copies settings to the Relay, confirms deletion, and sends a Hub profile", async () => {
  resetServer();
  const controller = await readyController();
  await controller.loadDeviceSyncPreview("dev-1");
  const host = document.createElement("div");
  document.body.append(host);
  const repaint = () => {
    if (repaintDeviceS3Card(host, () => buildDeviceS3Card("dev-1", "Studio Mac", true, controller))) return;
    host.append(buildDeviceS3Card("dev-1", "Studio Mac", true, controller));
  };
  controller.subscribe(() => repaint());
  repaint();
  try {
    const card = host.querySelector<HTMLElement>(".s3-device-card")!;
    assert.match(card.textContent ?? "", /S3 Storage/);
    assert.match(card.textContent ?? "", /device-bucket/);
    assert.match(card.textContent ?? "", /Amazon S3 · us-east-1/);
    assert.match(card.textContent ?? "", /On/);
    assert.equal((card.textContent ?? "").includes(DEVICE_SECRET), false);

    buttonByText(card, "Copy to Relay").click();
    await flush();
    assert.deepEqual(lastRequest("POST", "/devices/dev-1/pull").body, { name: "device-bucket" });
    assert.equal(server.profiles.length, 3);
    assert.equal(server.secrets.p3, DEVICE_SECRET);
    assert.equal(controller.getDeviceOperation("dev-1", "pull", "device")?.status, "done");
    assert.match(host.querySelector(".th-device-live")?.textContent ?? "", /Copied to Relay: device-bucket/);

    const deleteButton = host.querySelector<HTMLButtonElement>("[data-provider-action=\"delete\"]")!;
    deleteButton.click();
    const confirmDialog = document.querySelector<HTMLElement>(".th-device-dialog")!;
    assert.match(confirmDialog.textContent ?? "", /Delete storage settings\?/);
    buttonByText(confirmDialog, "Delete").click();
    await flush();
    assert.equal(lastRequest("POST", "/devices/dev-1/remove").path, "/devices/dev-1/remove");
    assert.equal(server.deviceStorage, null);
    assert.match(host.querySelector(".s3-device-card")?.textContent ?? "", /No S3 storage on this device/);

    buttonByText(host, "Send from Hub").click();
    await flush();
    const hubDialog = document.querySelector<HTMLElement>(".th-device-dialog")!;
    assert.match(hubDialog.textContent ?? "", /Send from Hub/);
    const rows = hubDialog.querySelectorAll(".th-device-hub-row");
    assert.equal(rows.length, 3);
    assert.equal(buttonByText(hubDialog, "Add").disabled, false);
    buttonByText(hubDialog, "Add").click();
    await flush();
    assert.deepEqual(lastRequest("POST", "/devices/dev-1/push").body, { profileId: "p1" });
    assert.equal(server.deviceStorage?.bucket, "hub-bucket");
    assert.match(host.querySelector(".s3-device-card")?.textContent ?? "", /hub-bucket/);
    assert.match(host.querySelector(".th-device-live")?.textContent ?? "", /Sent Hub Attachments/);
  } finally {
    document.querySelector(".th-overlay")?.remove();
    host.remove();
  }
});

test("device card asks before replacing settings that point at another bucket", async () => {
  resetServer();
  const controller = await readyController();
  await controller.loadDeviceSyncPreview("dev-1");
  const host = document.createElement("div");
  document.body.append(host);
  const repaint = () => {
    if (repaintDeviceS3Card(host, () => buildDeviceS3Card("dev-1", "Studio Mac", true, controller))) return;
    host.append(buildDeviceS3Card("dev-1", "Studio Mac", true, controller));
  };
  controller.subscribe(() => repaint());
  repaint();
  try {
    buttonByText(host, "Send from Hub").click();
    await flush();
    const hubDialog = document.querySelector<HTMLElement>(".th-device-dialog")!;
    const replace = Array.from(hubDialog.querySelectorAll<HTMLButtonElement>(".th-device-hub-action"))
      .find((button) => button.dataset.hubProviderId === "p2")!;
    assert.equal(replace.textContent?.trim(), "Replace");
    replace.click();
    const confirmDialogs = document.querySelectorAll<HTMLElement>(".th-device-dialog");
    const confirmDialog = confirmDialogs[confirmDialogs.length - 1]!;
    assert.match(confirmDialog.textContent ?? "", /Replace storage settings\?/);
    assert.match(confirmDialog.textContent ?? "", /device-bucket/);
    assert.equal(requests.some((request) => request.path.endsWith("/push")), false);
    buttonByText(confirmDialog, "Replace").click();
    await flush();
    assert.equal(server.deviceStorage?.bucket, "cos-bucket");
  } finally {
    document.querySelectorAll(".th-overlay").forEach((overlay) => overlay.remove());
    host.remove();
  }
});

test("hub card repaint swaps only the S3 card and keeps the rail scroll", async () => {
  const before = document.createElement("div");
  before.className = "card";
  const card = document.createElement("div");
  card.className = "card token-hub-card s3-hub-card";
  const rail = document.createElement("ul");
  rail.className = "th-provider-list";
  card.append(rail);
  const after = document.createElement("div");
  after.className = "card";
  const container = document.createElement("div");
  container.append(before, card, after);
  document.body.append(container);
  const scroll = { value: 0 };
  Object.defineProperty(rail, "scrollTop", { configurable: true, get: () => scroll.value, set: (next: number) => { scroll.value = next; } });
  scroll.value = 96;

  let freshScroll = -1;
  const swapped = repaintS3HubCard(container, () => {
    const fresh = document.createElement("div");
    fresh.className = "card token-hub-card s3-hub-card";
    const freshRail = document.createElement("ul");
    freshRail.className = "th-provider-list";
    Object.defineProperty(freshRail, "scrollTop", { configurable: true, get: () => 0, set: (next: number) => { freshScroll = next; } });
    fresh.append(freshRail);
    return fresh;
  });

  assert.equal(swapped, true);
  assert.equal(container.children[0], before);
  assert.equal(container.children[2], after);
  assert.equal(card.isConnected, false);
  assert.equal(freshScroll, 96);
  container.remove();

  const empty = document.createElement("div");
  assert.equal(repaintS3HubCard(empty, () => document.createElement("div")), false);
});
