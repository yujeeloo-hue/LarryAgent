import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import type { ObjectStorageConfig } from "../settings/types.js";
import {
  AZURE_STORAGE_VERSION,
  azureObjectUrl,
  buildAzureSharedKeyStringToSign,
  isAzureSasToken,
  prepareAzureBlobRequest,
  presignAzureBlobGet,
  resolveAzureEndpoint,
  signAzureSharedKey,
} from "./azureBlob.js";

const AZURITE_KEY =
  "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";

const AZURE_CONFIG: ObjectStorageConfig = {
  provider: "azure",
  region: "",
  bucket: "images",
  accessKeyId: "MyStorageAcct",
  keyPrefix: "jellybot/",
  urlMode: "presigned",
  enabled: true,
};

test("resolveAzureEndpoint builds default blob host and respects custom endpoint", () => {
  assert.equal(
    resolveAzureEndpoint(AZURE_CONFIG).host,
    "mystorageacct.blob.core.windows.net",
  );
  assert.equal(
    resolveAzureEndpoint({
      ...AZURE_CONFIG,
      endpoint: "https://mystorageacct.blob.core.chinacloudapi.cn/",
    }).host,
    "mystorageacct.blob.core.chinacloudapi.cn",
  );
});

test("azureObjectUrl places container in path and encodes each segment", () => {
  assert.equal(
    azureObjectUrl(AZURE_CONFIG, "jellybot/img 1.png"),
    "https://mystorageacct.blob.core.windows.net/images/jellybot/img%201.png",
  );
});

test("buildAzureSharedKeyStringToSign matches Azure 2015-02-21+ specification", () => {
  const stringToSign = buildAzureSharedKeyStringToSign({
    method: "PUT",
    accountName: "MyStorageAcct",
    encodedPath: "/images/jellybot/img%201.png",
    headers: {
      "content-length": "8",
      "content-type": "image/png",
      "x-ms-version": AZURE_STORAGE_VERSION,
      "x-ms-date": "Sat, 12 Dec 2026 13:00:00 GMT",
      "x-ms-blob-type": "BlockBlob",
    },
  });
  assert.equal(
    stringToSign,
    [
      "PUT",
      "",
      "",
      "8",
      "",
      "image/png",
      "",
      "",
      "",
      "",
      "",
      "",
      "x-ms-blob-type:BlockBlob",
      "x-ms-date:Sat, 12 Dec 2026 13:00:00 GMT",
      `x-ms-version:${AZURE_STORAGE_VERSION}`,
      "/mystorageacct/images/jellybot/img%201.png",
    ].join("\n"),
  );

  const zeroLength = buildAzureSharedKeyStringToSign({
    method: "PUT",
    accountName: "mystorageacct",
    encodedPath: "/images/empty.txt",
    headers: {
      "content-length": "0",
      "x-ms-date": "Sat, 12 Dec 2026 13:00:00 GMT",
      "x-ms-version": AZURE_STORAGE_VERSION,
      "x-ms-blob-type": "BlockBlob",
    },
  });
  assert.equal(zeroLength.split("\n")[3], "");
});

test("signAzureSharedKey produces valid SharedKey HMAC-SHA256 header", () => {
  const headers = {
    "content-length": "4",
    "content-type": "text/plain",
    "x-ms-blob-type": "BlockBlob",
    "x-ms-date": "Sat, 12 Dec 2026 13:00:00 GMT",
    "x-ms-version": AZURE_STORAGE_VERSION,
  };
  const auth = signAzureSharedKey({
    method: "PUT",
    accountName: "devstoreaccount1",
    accountKey: AZURITE_KEY,
    encodedPath: "/images/hello.txt",
    headers,
  });
  const expectedString = buildAzureSharedKeyStringToSign({
    method: "PUT",
    accountName: "devstoreaccount1",
    encodedPath: "/images/hello.txt",
    headers,
  });
  const expectedSig = createHmac("sha256", Buffer.from(AZURITE_KEY, "base64"))
    .update(expectedString, "utf8")
    .digest("base64");
  assert.equal(auth, `SharedKey devstoreaccount1:${expectedSig}`);
});

test("presignAzureBlobGet builds 16-line Blob Service SAS with decoded canonicalizedResource", () => {
  const now = new Date("2026-12-12T13:00:00.000Z");
  const url = presignAzureBlobGet({
    config: AZURE_CONFIG,
    secretAccessKey: AZURITE_KEY,
    key: "jellybot/img 1.png",
    now,
    expiresInSeconds: 3600,
  });
  const parsed = new URL(url);
  assert.equal(parsed.origin, "https://mystorageacct.blob.core.windows.net");
  assert.equal(parsed.pathname, "/images/jellybot/img%201.png");
  assert.equal(parsed.searchParams.get("sv"), AZURE_STORAGE_VERSION);
  assert.equal(parsed.searchParams.get("spr"), "https");
  assert.equal(parsed.searchParams.get("se"), "2026-12-12T14:00:00Z");
  assert.equal(parsed.searchParams.get("sr"), "b");
  assert.equal(parsed.searchParams.get("sp"), "r");

  const expectedStringToSign = [
    "r",
    "",
    "2026-12-12T14:00:00Z",
    "/blob/mystorageacct/images/jellybot/img 1.png",
    "",
    "",
    "https",
    AZURE_STORAGE_VERSION,
    "b",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
  ].join("\n");
  const expectedSig = createHmac("sha256", Buffer.from(AZURITE_KEY, "base64"))
    .update(expectedStringToSign, "utf8")
    .digest("base64");
  assert.equal(parsed.searchParams.get("sig"), expectedSig);
});

test("SAS token detection distinguishes SAS tokens from Base64 account keys and passes through", () => {
  const sas = "?sv=2022-11-02&ss=b&srt=o&sp=rwd&se=2027-01-01T00:00:00Z&sig=abc%2B123%3D";
  assert.equal(isAzureSasToken(AZURITE_KEY), false);
  assert.equal(isAzureSasToken(sas), true);
  assert.equal(isAzureSasToken(sas.slice(1)), true);

  const prepared = prepareAzureBlobRequest({
    config: AZURE_CONFIG,
    secretAccessKey: sas,
    method: "PUT",
    key: "jellybot/a.png",
    body: Buffer.from("png"),
    contentType: "image/png",
    now: new Date("2026-12-12T13:00:00.000Z"),
  });
  assert.equal(
    prepared.url,
    `https://mystorageacct.blob.core.windows.net/images/jellybot/a.png?${sas.slice(1)}`,
  );
  assert.equal(prepared.headers["x-ms-blob-type"], "BlockBlob");
  assert.equal(prepared.headers["content-type"], "image/png");
  assert.equal(prepared.headers["content-length"], "3");
  assert.equal(prepared.headers["Authorization"], undefined);

  const presigned = presignAzureBlobGet({
    config: AZURE_CONFIG,
    secretAccessKey: sas,
    key: "jellybot/a.png",
    now: new Date("2026-12-12T13:00:00.000Z"),
    expiresInSeconds: 3600,
  });
  assert.equal(
    presigned,
    `https://mystorageacct.blob.core.windows.net/images/jellybot/a.png?${sas.slice(1)}`,
  );
});
