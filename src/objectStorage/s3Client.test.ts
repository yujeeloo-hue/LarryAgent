import assert from "node:assert/strict";
import { test } from "node:test";
import type { ObjectStorageConfig } from "../settings/types.js";
import {
  buildModelUrl,
  buildObjectKey,
  objectUrl,
  presignObjectUrl,
  putObject,
  resolveEndpoint,
  testConnection,
  type S3FetchLike,
} from "./s3Client.js";

const AWS_CONFIG: ObjectStorageConfig = {
  provider: "amazon",
  region: "us-east-1",
  bucket: "my-bucket",
  accessKeyId: "AKIDEXAMPLE",
  urlMode: "presigned",
  enabled: true,
};

const COS_CONFIG: ObjectStorageConfig = {
  provider: "tencent",
  region: "ap-guangzhou",
  bucket: "mybucket-1250000000",
  accessKeyId: "AKIDEXAMPLE",
  keyPrefix: "jellybot/",
  urlMode: "public",
  enabled: true,
};

const TOS_CONFIG: ObjectStorageConfig = {
  provider: "volcengine",
  region: "cn-beijing",
  bucket: "my-tos-bucket",
  accessKeyId: "AKLTEXAMPLE",
  keyPrefix: "jellybot/",
  urlMode: "presigned",
  enabled: true,
};

const AZURE_KEY =
  "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";

const AZURE_CONFIG: ObjectStorageConfig = {
  provider: "azure",
  region: "",
  bucket: "images",
  accessKeyId: "mystorageacct",
  keyPrefix: "jellybot/",
  urlMode: "presigned",
  enabled: true,
};

function stubFetch(
  capture: { url: string; method: string; headers: Record<string, string>; body?: Buffer }[],
  status = 200,
): S3FetchLike {
  return async (url, init) => {
    capture.push({ url, method: init.method, headers: init.headers, body: init.body });
    return { status, statusText: status === 200 ? "OK" : "Bad", text: async () => "" };
  };
}

test("resolveEndpoint builds virtual-hosted hosts for all presets", () => {
  assert.equal(resolveEndpoint(AWS_CONFIG).host, "my-bucket.s3.us-east-1.amazonaws.com");
  assert.equal(
    resolveEndpoint(COS_CONFIG).host,
    "mybucket-1250000000.cos.ap-guangzhou.myqcloud.com",
  );
  assert.equal(
    resolveEndpoint(TOS_CONFIG).host,
    "my-tos-bucket.tos-s3-cn-beijing.volces.com",
  );
  assert.equal(
    resolveEndpoint({ ...AWS_CONFIG, endpoint: "cdn.example.com/prefix/" }).host,
    "cdn.example.com/prefix",
  );
});

test("buildObjectKey nests date folder + uuid under keyPrefix", () => {
  const now = new Date("2026-08-27T10:00:00Z");
  const key = buildObjectKey(COS_CONFIG, ".png", now);
  assert.match(key, /^jellybot\/20260827\/[0-9a-f-]{36}\.png$/);
  const bare = buildObjectKey(AWS_CONFIG, "png", now);
  assert.match(bare, /^20260827\/[0-9a-f-]{36}\.png$/);
});

test("objectUrl encodes each path segment but keeps slashes", () => {
  assert.equal(
    objectUrl(AWS_CONFIG, "jellybot/img 1.png"),
    "https://my-bucket.s3.us-east-1.amazonaws.com/jellybot/img%201.png",
  );
});

test("putObject signs PUT with UNSIGNED-PAYLOAD and returns url by mode", async () => {
  const capture: Parameters<typeof stubFetch>[0] = [];
  const fetchImpl = stubFetch(capture);
  const key = "jellybot/20260827/abc.png";
  const result = await putObject(
    { config: AWS_CONFIG, secretAccessKey: "s3cr3t", fetchImpl },
    key,
    Buffer.from("fake-png"),
    "image/png",
  );
  assert.equal(capture.length, 1);
  const call = capture[0]!;
  assert.equal(call.method, "PUT");
  assert.equal(call.url, `https://my-bucket.s3.us-east-1.amazonaws.com/${key}`);
  assert.equal(call.headers["content-type"], "image/png");
  assert.equal(call.headers["x-amz-content-sha256"], "UNSIGNED-PAYLOAD");
  assert.match(
    call.headers["Authorization"] ?? "",
    /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/s3\/aws4_request/,
  );
  assert.match(result.url, /X-Amz-Signature=[0-9a-f]{64}/);
  assert.equal(result.key, key);
});

test("buildModelUrl public mode returns unsigned object URL", async () => {
  const url = await buildModelUrl(
    { config: COS_CONFIG, secretAccessKey: "s3cr3t", fetchImpl: stubFetch([]) },
    "jellybot/a.png",
  );
  assert.equal(
    url,
    "https://mybucket-1250000000.cos.ap-guangzhou.myqcloud.com/jellybot/a.png",
  );
});

test("presignObjectUrl embeds expiry and host header scope", () => {
  const url = presignObjectUrl(
    { config: AWS_CONFIG, secretAccessKey: "s3cr3t", fetchImpl: stubFetch([]) },
    "jellybot/a.png",
    3600,
  );
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("X-Amz-Expires"), "3600");
  assert.equal(parsed.searchParams.get("X-Amz-SignedHeaders"), "host");
});

test("testConnection PUTs then DELETEs a probe object", async () => {
  const capture: Parameters<typeof stubFetch>[0] = [];
  await testConnection({
    config: AWS_CONFIG,
    secretAccessKey: "s3cr3t",
    fetchImpl: stubFetch(capture),
  });
  assert.equal(capture.length, 2);
  assert.equal(capture[0]!.method, "PUT");
  assert.match(capture[0]!.url, /_jellybot_probe_[0-9a-f-]{36}\.txt$/);
  assert.equal(capture[1]!.method, "DELETE");
});

test("putObject throws S3Error with status on 403", async () => {
  const capture: Parameters<typeof stubFetch>[0] = [];
  await assert.rejects(
    putObject(
      {
        config: AWS_CONFIG,
        secretAccessKey: "wrong",
        fetchImpl: stubFetch(capture, 403),
      },
      "jellybot/a.png",
      Buffer.from("x"),
      "image/png",
    ),
    /403/,
  );
});

test("Azure putObject signs SharedKey BlockBlob PUT and returns Service SAS or public URL", async () => {
  const capture: Parameters<typeof stubFetch>[0] = [];
  const fetchImpl = stubFetch(capture, 201);
  const key = "jellybot/20261212/abc.png";
  const result = await putObject(
    {
      config: AZURE_CONFIG,
      secretAccessKey: AZURE_KEY,
      fetchImpl,
      now: () => new Date("2026-12-12T13:00:00Z"),
    },
    key,
    Buffer.from("fake-png"),
    "image/png",
  );
  assert.equal(capture.length, 1);
  const call = capture[0]!;
  assert.equal(call.method, "PUT");
  assert.equal(call.url, `https://mystorageacct.blob.core.windows.net/images/${key}`);
  assert.equal(call.headers["x-ms-blob-type"], "BlockBlob");
  assert.equal(call.headers["content-type"], "image/png");
  assert.equal(call.headers["content-length"], "8");
  assert.match(call.headers["Authorization"] ?? "", /^SharedKey mystorageacct:/);
  const parsed = new URL(result.url);
  assert.equal(parsed.pathname, `/images/${key}`);
  assert.equal(parsed.searchParams.get("sr"), "b");
  assert.equal(parsed.searchParams.get("sp"), "r");
  assert.ok(parsed.searchParams.get("sig"));

  const publicUrl = await buildModelUrl(
    {
      config: { ...AZURE_CONFIG, urlMode: "public" },
      secretAccessKey: AZURE_KEY,
      fetchImpl: stubFetch([]),
    },
    key,
  );
  assert.equal(
    publicUrl,
    `https://mystorageacct.blob.core.windows.net/images/${key}`,
  );
});

test("Azure testConnection PUTs and DELETEs probe blob", async () => {
  const capture: Parameters<typeof stubFetch>[0] = [];
  await testConnection({
    config: AZURE_CONFIG,
    secretAccessKey: AZURE_KEY,
    fetchImpl: stubFetch(capture, 201),
    now: () => new Date("2026-12-12T13:00:00Z"),
  });
  assert.equal(capture.length, 2);
  assert.equal(capture[0]!.method, "PUT");
  assert.match(
    capture[0]!.url,
    /^https:\/\/mystorageacct\.blob\.core\.windows\.net\/images\/jellybot\/_jellybot_probe_[0-9a-f-]{36}\.txt$/,
  );
  assert.equal(capture[0]!.headers["x-ms-blob-type"], "BlockBlob");
  assert.equal(capture[1]!.method, "DELETE");
  assert.match(capture[1]!.headers["Authorization"] ?? "", /^SharedKey mystorageacct:/);
});

test("Volcengine TOS putObject signs virtual-hosted tos-s3 endpoint with AWS4-HMAC-SHA256", async () => {
  const capture: Parameters<typeof stubFetch>[0] = [];
  const key = "jellybot/20261212/a.png";
  const result = await putObject(
    {
      config: TOS_CONFIG,
      secretAccessKey: "tos-secret",
      fetchImpl: stubFetch(capture, 200),
      now: () => new Date("2026-12-12T13:00:00Z"),
    },
    key,
    Buffer.from("png-bytes"),
    "image/png",
  );
  assert.equal(capture.length, 1);
  assert.equal(
    capture[0]!.url,
    `https://my-tos-bucket.tos-s3-cn-beijing.volces.com/${key}`,
  );
  assert.match(
    capture[0]!.headers["Authorization"] ?? "",
    /^AWS4-HMAC-SHA256 Credential=AKLTEXAMPLE\/20261212\/cn-beijing\/s3\/aws4_request/,
  );
  assert.match(
    result.url,
    /^https:\/\/my-tos-bucket\.tos-s3-cn-beijing\.volces\.com\/jellybot\/20261212\/a\.png\?/,
  );
  assert.match(result.url, /X-Amz-Signature=[0-9a-f]{64}/);
});
