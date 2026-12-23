import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import type { ObjectStorageConfig } from "../settings/types.js";
import {
  GCS_V4_ALGORITHM,
  extractServiceAccountEmail,
  firebaseDownloadUrl,
  googleObjectUrl,
  parseGoogleCredentials,
  presignGoogleObjectUrl,
  resolveGoogleEndpoint,
  signGoogleServiceAccountJwt,
} from "./googleCloud.js";
import { sha256Hex, UNSIGNED_PAYLOAD, uriEncode } from "./s3SigV4.js";
import { putObject, testConnection, type S3FetchLike } from "./s3Client.js";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const SA_EMAIL = "larry-storage@my-project.iam.gserviceaccount.com";
const SA_JSON = JSON.stringify({
  type: "service_account",
  project_id: "my-project",
  client_email: SA_EMAIL,
  private_key: privateKey,
  token_uri: "https://oauth2.googleapis.com/token",
});

const GCS_CONFIG: ObjectStorageConfig = {
  provider: "gcs",
  region: "",
  bucket: "my-gcs-bucket",
  accessKeyId: "GOOG1EEXAMPLEKEY",
  keyPrefix: "jellybot/",
  urlMode: "presigned",
  enabled: true,
};

const FIREBASE_CONFIG: ObjectStorageConfig = {
  provider: "firebase",
  region: "",
  bucket: "my-app.firebasestorage.app",
  accessKeyId: SA_EMAIL,
  keyPrefix: "jellybot/",
  urlMode: "public",
  enabled: true,
};

test("resolveGoogleEndpoint uses path-style storage.googleapis.com and auto region", () => {
  assert.deepEqual(resolveGoogleEndpoint(GCS_CONFIG), {
    host: "storage.googleapis.com",
    origin: "https://storage.googleapis.com",
    region: "auto",
  });
  assert.equal(
    googleObjectUrl(FIREBASE_CONFIG, "jellybot/img 1.png"),
    "https://storage.googleapis.com/my-app.firebasestorage.app/jellybot/img%201.png",
  );
  assert.equal(
    firebaseDownloadUrl("gs://my-app.firebasestorage.app/", "jellybot/img 1.png", "tok-123"),
    "https://firebasestorage.googleapis.com/v0/b/my-app.firebasestorage.app/o/jellybot%2Fimg%201.png?alt=media&token=tok-123",
  );
});

test("parseGoogleCredentials detects Service Account JSON, raw PEM key, and HMAC key", () => {
  assert.equal(extractServiceAccountEmail(SA_JSON), SA_EMAIL);
  assert.equal(extractServiceAccountEmail("hmac-secret"), null);

  const fromJson = parseGoogleCredentials("", SA_JSON);
  assert.equal(fromJson.kind, "service-account");
  if (fromJson.kind === "service-account") {
    assert.equal(fromJson.clientEmail, SA_EMAIL);
    assert.equal(fromJson.tokenUri, "https://oauth2.googleapis.com/token");
  }

  const fromPem = parseGoogleCredentials(SA_EMAIL, privateKey.replace(/\n/g, "\\n"));
  assert.equal(fromPem.kind, "service-account");
  if (fromPem.kind === "service-account") {
    assert.equal(fromPem.clientEmail, SA_EMAIL);
    assert.ok(fromPem.privateKey.includes("\n"));
  }

  const fromHmac = parseGoogleCredentials("GOOG1EKEY", "super-secret-hmac");
  assert.deepEqual(fromHmac, {
    kind: "hmac",
    accessKeyId: "GOOG1EKEY",
    secretAccessKey: "super-secret-hmac",
  });
});

test("signGoogleServiceAccountJwt produces a verifiable RS256 JWT", () => {
  const creds = parseGoogleCredentials(SA_EMAIL, SA_JSON);
  assert.equal(creds.kind, "service-account");
  if (creds.kind !== "service-account") return;

  const now = new Date("2026-12-12T13:00:00Z");
  const jwt = signGoogleServiceAccountJwt(creds, now);
  const [h, p, s] = jwt.split(".");
  assert.ok(h && p && s);
  const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8")) as Record<string, string>;
  const claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as Record<string, unknown>;
  assert.deepEqual(header, { alg: "RS256", typ: "JWT" });
  assert.equal(claims.iss, SA_EMAIL);
  assert.equal(claims.aud, "https://oauth2.googleapis.com/token");
  assert.equal(claims.scope, "https://www.googleapis.com/auth/devstorage.read_write");
  assert.equal(claims.iat, Math.floor(now.getTime() / 1000));
  assert.equal(claims.exp, Math.floor(now.getTime() / 1000) + 3600);

  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${h}.${p}`, "utf8");
  assert.equal(verifier.verify(publicKey, Buffer.from(s, "base64url")), true);
});

test("presignGoogleObjectUrl produces verifiable GOOG4-RSA-SHA256 signed URLs for service accounts", () => {
  const now = new Date("2026-12-12T13:00:00Z");
  const url = presignGoogleObjectUrl({
    config: { ...GCS_CONFIG, accessKeyId: SA_EMAIL },
    secretAccessKey: SA_JSON,
    key: "jellybot/img 1.png",
    now,
    expiresInSeconds: 3600,
  });
  const parsed = new URL(url);
  assert.equal(parsed.origin, "https://storage.googleapis.com");
  assert.equal(parsed.pathname, "/my-gcs-bucket/jellybot/img%201.png");
  assert.equal(parsed.searchParams.get("X-Goog-Algorithm"), GCS_V4_ALGORITHM);
  assert.equal(
    parsed.searchParams.get("X-Goog-Credential"),
    `${SA_EMAIL}/20261212/auto/storage/goog4_request`,
  );
  assert.equal(parsed.searchParams.get("X-Goog-Date"), "20261212T130000Z");
  assert.equal(parsed.searchParams.get("X-Goog-Expires"), "3600");
  assert.equal(parsed.searchParams.get("X-Goog-SignedHeaders"), "host");
  const signatureHex = parsed.searchParams.get("X-Goog-Signature") ?? "";
  assert.match(signatureHex, /^[0-9a-f]+$/);

  const canonicalQuery = [
    ["X-Goog-Algorithm", GCS_V4_ALGORITHM],
    ["X-Goog-Credential", `${SA_EMAIL}/20261212/auto/storage/goog4_request`],
    ["X-Goog-Date", "20261212T130000Z"],
    ["X-Goog-Expires", "3600"],
    ["X-Goog-SignedHeaders", "host"],
  ]
    .map(([k, v]) => `${uriEncode(k!)}=${uriEncode(v!)}`)
    .join("&");
  const canonicalRequest = [
    "GET",
    "/my-gcs-bucket/jellybot/img%201.png",
    canonicalQuery,
    "host:storage.googleapis.com",
    "",
    "host",
    UNSIGNED_PAYLOAD,
  ].join("\n");
  const stringToSign = [
    GCS_V4_ALGORITHM,
    "20261212T130000Z",
    "20261212/auto/storage/goog4_request",
    sha256Hex(canonicalRequest),
  ].join("\n");
  const verifier = createVerify("RSA-SHA256");
  verifier.update(stringToSign, "utf8");
  assert.equal(verifier.verify(publicKey, Buffer.from(signatureHex, "hex")), true);
});

test("GCS HMAC putObject signs path-style PUT with AWS4-HMAC-SHA256 and region auto", async () => {
  const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
  const fetchImpl: S3FetchLike = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers });
    return { status: 200, statusText: "OK", text: async () => "" };
  };
  const key = "jellybot/20261212/a.png";
  const result = await putObject(
    {
      config: GCS_CONFIG,
      secretAccessKey: "hmac-secret-value",
      fetchImpl,
      now: () => new Date("2026-12-12T13:00:00Z"),
    },
    key,
    Buffer.from("png-bytes"),
    "image/png",
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.method, "PUT");
  assert.equal(calls[0]!.url, `https://storage.googleapis.com/my-gcs-bucket/${key}`);
  assert.match(
    calls[0]!.headers["Authorization"] ?? "",
    /^AWS4-HMAC-SHA256 Credential=GOOG1EEXAMPLEKEY\/20261212\/auto\/s3\/aws4_request/,
  );
  assert.match(result.url, /^https:\/\/storage\.googleapis\.com\/my-gcs-bucket\/jellybot\/20261212\/a\.png\?/);
  assert.match(result.url, /X-Amz-Signature=[0-9a-f]{64}/);
});

test("Firebase Service Account public putObject uses multipart upload with firebaseStorageDownloadTokens and caches OAuth2 token", async () => {
  const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: Buffer }> = [];
  const fetchImpl: S3FetchLike = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    if (url === "https://oauth2.googleapis.com/token") {
      return {
        status: 200,
        statusText: "OK",
        text: async () => JSON.stringify({ access_token: "ya29.fake-token", expires_in: 3600 }),
      };
    }
    return { status: 200, statusText: "OK", text: async () => "{}" };
  };
  const now = () => new Date("2026-12-12T13:00:00Z");
  const key = "jellybot/20261212/photo.png";
  const result = await putObject(
    { config: FIREBASE_CONFIG, secretAccessKey: SA_JSON, fetchImpl, now },
    key,
    Buffer.from("fake-png-data"),
    "image/png",
  );

  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.url, "https://oauth2.googleapis.com/token");
  assert.equal(calls[1]!.method, "POST");
  assert.equal(
    calls[1]!.url,
    "https://storage.googleapis.com/upload/storage/v1/b/my-app.firebasestorage.app/o?uploadType=multipart",
  );
  assert.equal(calls[1]!.headers["Authorization"], "Bearer ya29.fake-token");
  assert.match(calls[1]!.headers["content-type"] ?? "", /^multipart\/related; boundary=jellybot_/);
  const bodyStr = calls[1]!.body?.toString("utf8") ?? "";
  assert.ok(bodyStr.includes('"firebaseStorageDownloadTokens"'));
  assert.ok(bodyStr.includes("fake-png-data"));

  const parsedUrl = new URL(result.url);
  assert.equal(parsedUrl.origin, "https://firebasestorage.googleapis.com");
  assert.equal(
    parsedUrl.pathname,
    `/v0/b/my-app.firebasestorage.app/o/${uriEncode(key)}`,
  );
  assert.equal(parsedUrl.searchParams.get("alt"), "media");
  const token = parsedUrl.searchParams.get("token") ?? "";
  assert.match(token, /^[0-9a-f-]{36}$/);
  assert.ok(bodyStr.includes(token));

  // Second call reuses the cached OAuth2 token without hitting oauth2.googleapis.com again
  await testConnection({
    config: FIREBASE_CONFIG,
    secretAccessKey: SA_JSON,
    fetchImpl,
    now,
  });
  const tokenCalls = calls.filter((c) => c.url === "https://oauth2.googleapis.com/token");
  assert.equal(tokenCalls.length, 1);
  assert.equal(calls[2]!.method, "PUT");
  assert.equal(calls[2]!.headers["Authorization"], "Bearer ya29.fake-token");
  assert.equal(calls[3]!.method, "DELETE");
  assert.equal(calls[3]!.headers["Authorization"], "Bearer ya29.fake-token");
});
