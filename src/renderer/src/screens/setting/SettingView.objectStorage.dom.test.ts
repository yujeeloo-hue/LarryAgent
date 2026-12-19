import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { dirname, resolve } from "node:path";
import { before, test } from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request: string, parent: NodeModule | undefined, isMain: boolean) {
  if (request.includes(".svg?raw")) {
    const filePath = request.slice(0, request.indexOf("?raw"));
    const resolved = parent?.filename ? resolve(dirname(parent.filename), filePath) : filePath;
    return readFileSync(resolved, "utf8");
  }
  if (request.includes("?raw")) return "";
  if (request.includes("?url")) return request.slice(0, request.indexOf("?url"));
  return originalLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
const NodeEvent = globalThis.Event;
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  Event: dom.window.Event,
  requestAnimationFrame: () => 0,
});
Object.assign(dom.window, { jellybot: { onRemoteStatus: () => () => {} } });

let SettingView: typeof import("./SettingView.js").SettingView;
before(async () => {
  ({ SettingView } = await import("./SettingView.js"));
});

test("Object Storage card supports Microsoft Azure Blob Storage with Azure SVG icon and adaptive fields", () => {
  const view = new SettingView("data");
  const card = view.root.querySelector<HTMLElement>('[data-card="objectstorage"]')!;
  const options = Array.from(
    view.objectStorageProviderSelect.el.querySelectorAll(".app-dropdown-option-label"),
  ).map((el) => el.textContent);
  assert.deepEqual(options, [
    "Amazon S3",
    "Tencent COS",
    "Volcengine TOS",
    "Azure Blob Storage",
    "Google Cloud Storage",
    "Firebase Storage",
  ]);
  const menuIcons = Array.from(view.objectStorageProviderSelect.el.querySelectorAll(
    '.app-dropdown-option > .app-dropdown-option-icon[aria-hidden="true"] > svg',
  ));
  assert.deepEqual(menuIcons.map((icon) => icon.getAttribute("viewBox")), [
    "0 0 24 24", "0 0 24 24", "0 0 24 24", "0 0 96 96", "0 -25 256 256", "0 0 600 600",
  ]);
  assert.deepEqual(menuIcons.slice(0, 3).map((icon) => icon.querySelector("title")?.textContent), [
    "AWS", "Tencent Cloud", "Volcengine (火山引擎)",
  ]);

  const regionRow = view.objectStorageRegionInput.closest<HTMLElement>(".setting-field")!;
  const bucketRow = view.objectStorageBucketInput.closest<HTMLElement>(".setting-field")!;
  const accountRow = view.objectStorageAccessKeyIdInput.closest<HTMLElement>(".setting-field")!;
  const secretLabel = card.querySelector<HTMLLabelElement>(
    'label[for="setting-object-storage-secret"]',
  )!;

  assert.equal(regionRow.hidden, false);
  assert.equal(bucketRow.querySelector(".setting-field-label")?.textContent, "Bucket");
  assert.equal(accountRow.querySelector(".setting-field-label")?.textContent, "Access Key ID");
  assert.equal(secretLabel.textContent, "Secret Access Key");

  const detail = card.querySelector<HTMLElement>(".setting-provider-detail")!;
  const grid = detail.querySelector<HTMLElement>(".setting-field-row")!;
  const header = card.querySelector<HTMLElement>(".setting-card-header")!;
  const enabledToggle = card.querySelector<HTMLInputElement>('input[name="objectStorageEnabled"]')!;
  assert.equal(enabledToggle, view.objectStorageEnabledToggle);
  assert.equal(enabledToggle.parentElement, header);
  assert.equal(header.lastElementChild, enabledToggle);
  assert.equal(header.querySelector(".setting-card-titles + .setting-toggle"), enabledToggle);
  assert.equal(enabledToggle.getAttribute("aria-label"), "Object storage enabled");
  assert.equal(enabledToggle.getAttribute("role"), "switch");
  assert.equal(detail.querySelector(".setting-toggle, .setting-toggle-row"), null);
  assert.equal(card.querySelector(".setting-card-body .setting-toggle-row"), null);
  const urlModeRow = view.objectStorageUrlModeSelect.el.closest<HTMLElement>(".setting-field")!;
  const secretRow = secretLabel.closest<HTMLElement>(".setting-field")!;
  assert.equal(urlModeRow.textContent?.startsWith("URL mode"), true);
  assert.equal(urlModeRow.parentElement, grid);
  assert.equal(secretRow.parentElement, grid);
  assert.deepEqual(
    Array.from(urlModeRow.parentElement!.children)
      .slice(-2)
      .map((el) => el.querySelector(".setting-field-label")?.textContent),
    ["URL mode", "Secret Access Key"],
  );
  assert.equal(
    Array.from(grid.children).filter((el) => el.classList.contains("setting-field")).length,
    8,
  );
  assert.equal(card.querySelector(".setting-api-key-block"), null);

  // Switch provider to Azure Blob Storage
  view.objectStorageProviderSelect.value = "azure";
  view.objectStorageProviderSelect.dispatchEvent(new NodeEvent("change"));

  assert.equal(regionRow.hidden, true);
  assert.equal(bucketRow.querySelector(".setting-field-label")?.textContent, "Container");
  assert.equal(accountRow.querySelector(".setting-field-label")?.textContent, "Storage Account");
  assert.equal(secretLabel.textContent, "Account Key / SAS");

  // Verify the provided Azure SVG icon is rendered with uniquified gradient IDs
  const brandIcon = card.querySelector<HTMLElement>(".setting-select-with-brand .setting-model-brand-icon")!;
  const svg = brandIcon.querySelector("svg")!;
  assert.ok(svg, "Azure SVG icon must be rendered");
  assert.equal(svg.getAttribute("viewBox"), "0 0 96 96");
  const markup = brandIcon.innerHTML;
  assert.match(markup, /#0078d4/i);
  assert.match(markup, /#114a8b/i);
  assert.match(markup, /#3ccbf4/i);
  const gradIds = Array.from(svg.querySelectorAll("linearGradient")).map((g) => g.getAttribute("id") ?? "");
  assert.equal(gradIds.length, 3);
  for (const id of gradIds) {
    assert.match(id, /^[abc]-[a-z0-9]+$/);
    assert.ok(markup.includes(`url(#${id})`), `path must reference uniquified gradient ${id}`);
  }

  // Azure draft only requires Container + Storage Account (no Region)
  view.objectStorageRegionInput.value = "";
  view.objectStorageBucketInput.value = "images";
  view.objectStorageAccessKeyIdInput.value = "mystorageacct";
  view.objectStorageEnabledToggle.checked = true;
  assert.deepEqual(view.getObjectStorageDraft(), {
    provider: "azure",
    region: "",
    bucket: "images",
    accessKeyId: "mystorageacct",
    endpoint: "",
    keyPrefix: "",
    urlMode: "presigned",
    enabled: true,
  });

  // Switching back to Amazon restores Region requirement and S3 labels
  view.objectStorageProviderSelect.value = "amazon";
  view.objectStorageProviderSelect.dispatchEvent(new NodeEvent("change"));
  assert.equal(regionRow.hidden, false);
  assert.equal(bucketRow.querySelector(".setting-field-label")?.textContent, "Bucket");
  assert.equal(accountRow.querySelector(".setting-field-label")?.textContent, "Access Key ID");
  assert.equal(secretLabel.textContent, "Secret Access Key");
  assert.equal(view.getObjectStorageDraft(), null);

  // fillObjectStorageDetail restores Azure state cleanly
  view.fillObjectStorageDetail({
    provider: "azure",
    region: "",
    bucket: "prod-images",
    accessKeyId: "prodaccount",
    endpoint: "prodaccount.blob.core.chinacloudapi.cn",
    keyPrefix: "jb/",
    urlMode: "public",
    enabled: true,
  });
  assert.equal(view.objectStorageProviderSelect.value, "azure");
  assert.equal(regionRow.hidden, true);
  assert.equal(view.objectStorageBucketInput.value, "prod-images");
  assert.equal(view.objectStorageAccessKeyIdInput.value, "prodaccount");
  assert.equal(view.objectStorageUrlModeSelect.value, "public");

  // Switch provider to Google Cloud Storage
  view.objectStorageProviderSelect.value = "gcs";
  view.objectStorageProviderSelect.dispatchEvent(new NodeEvent("change"));
  assert.equal(regionRow.hidden, true);
  assert.equal(bucketRow.querySelector(".setting-field-label")?.textContent, "Bucket");
  assert.equal(
    accountRow.querySelector(".setting-field-label")?.textContent,
    "Access Key / Service Account",
  );
  assert.equal(secretLabel.textContent, "Secret / Service Account JSON");
  const gcsSvg = brandIcon.querySelector("svg")!;
  assert.equal(gcsSvg.getAttribute("viewBox"), "0 -25 256 256");
  assert.match(brandIcon.innerHTML, /#EA4335/);
  assert.match(brandIcon.innerHTML, /#4285F4/);
  assert.match(brandIcon.innerHTML, /#34A853/);
  assert.match(brandIcon.innerHTML, /#FBBC05/);
  view.objectStorageBucketInput.value = "gs://my-gcs-bucket/";
  view.objectStorageAccessKeyIdInput.value = "GOOG1EKEY";
  assert.deepEqual(view.getObjectStorageDraft(), {
    provider: "gcs",
    region: "",
    bucket: "my-gcs-bucket",
    accessKeyId: "GOOG1EKEY",
    endpoint: "prodaccount.blob.core.chinacloudapi.cn",
    keyPrefix: "jb/",
    urlMode: "public",
    enabled: true,
  });

  // Switch provider to Firebase Storage
  view.objectStorageProviderSelect.value = "firebase";
  view.objectStorageProviderSelect.dispatchEvent(new NodeEvent("change"));
  assert.equal(regionRow.hidden, true);
  assert.equal(view.objectStorageBucketInput.placeholder, "my-app.firebasestorage.app");
  const firebaseSvg = brandIcon.querySelector("svg")!;
  assert.equal(firebaseSvg.getAttribute("viewBox"), "0 0 600 600");
  assert.match(brandIcon.innerHTML, /#FF9100/);
  assert.match(brandIcon.innerHTML, /#FFC400/);
  assert.match(brandIcon.innerHTML, /#DD2C00/);
  view.objectStorageBucketInput.value = "my-app.firebasestorage.app";
  view.objectStorageAccessKeyIdInput.value = "sa@my-app.iam.gserviceaccount.com";
  assert.equal(view.getObjectStorageDraft()?.provider, "firebase");

  // Switch provider to Volcengine TOS
  view.objectStorageProviderSelect.value = "volcengine";
  view.objectStorageProviderSelect.dispatchEvent(new NodeEvent("change"));
  assert.equal(regionRow.hidden, false);
  assert.equal(view.objectStorageRegionInput.placeholder, "cn-beijing / cn-shanghai");
  assert.equal(bucketRow.querySelector(".setting-field-label")?.textContent, "Bucket");
  assert.equal(accountRow.querySelector(".setting-field-label")?.textContent, "Access Key ID");
  assert.equal(secretLabel.textContent, "Secret Access Key");
  const volcSvg = brandIcon.querySelector("svg")!;
  assert.equal(volcSvg.getAttribute("viewBox"), "0 0 24 24");
  assert.match(brandIcon.innerHTML, /#00E5E5/);
  assert.match(brandIcon.innerHTML, /#006EFF/);
  view.objectStorageRegionInput.value = "";
  view.objectStorageBucketInput.value = "my-tos-bucket";
  view.objectStorageAccessKeyIdInput.value = "AKLTEXAMPLE";
  assert.equal(view.getObjectStorageDraft(), null, "Volcengine TOS requires region");
  view.objectStorageRegionInput.value = "cn-beijing";
  assert.equal(view.getObjectStorageDraft()?.provider, "volcengine");
  assert.equal(view.getObjectStorageDraft()?.region, "cn-beijing");
});
