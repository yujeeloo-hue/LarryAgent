import { createSign, randomUUID } from "node:crypto";
import type {
  ObjectStorageConfig,
  ObjectStorageProviderKind,
} from "../settings/types.js";
import {
  sha256Hex,
  signRequest,
  presignGet,
  UNSIGNED_PAYLOAD,
  uriEncode,
} from "./s3SigV4.js";
import type { S3FetchLike } from "./s3Client.js";

export const DEFAULT_GCS_HOST = "storage.googleapis.com";
export const DEFAULT_GOOGLE_TOKEN_URI = "https://oauth2.googleapis.com/token";
export const GOOGLE_STORAGE_SCOPE =
  "https://www.googleapis.com/auth/devstorage.read_write";
export const GCS_V4_ALGORITHM = "GOOG4-RSA-SHA256";
export const GCS_V4_MAX_EXPIRES_SECONDS = 7 * 24 * 60 * 60;

export type GoogleEndpointInfo = {
  host: string;
  origin: string;
  region: string;
};

export type GoogleCredentials =
  | {
      kind: "hmac";
      accessKeyId: string;
      secretAccessKey: string;
    }
  | {
      kind: "service-account";
      clientEmail: string;
      privateKey: string;
      tokenUri: string;
    };

export function isGoogleStorageProvider(
  provider: ObjectStorageProviderKind,
): provider is "gcs" | "firebase" {
  return provider === "gcs" || provider === "firebase";
}

export function cleanGoogleBucket(bucket: string): string {
  return bucket.trim().replace(/^gs:\/\//i, "").replace(/\/+$/, "");
}

export function resolveGoogleEndpoint(
  config: ObjectStorageConfig,
): GoogleEndpointInfo {
  const custom = config.endpoint?.trim();
  const host = custom
    ? custom.replace(/^https?:\/\//, "").replace(/\/+$/, "")
    : DEFAULT_GCS_HOST;
  return {
    host,
    origin: `https://${host}`,
    region: config.region.trim() || "auto",
  };
}

export function encodeGoogleObjectPath(bucket: string, key: string): string {
  const cleanBucket = cleanGoogleBucket(bucket);
  const cleanKey = key.replace(/^\/+/, "");
  const encodedKey = cleanKey
    .split("/")
    .map((seg) => uriEncode(seg))
    .join("/");
  return `/${uriEncode(cleanBucket)}/${encodedKey}`;
}

export function googleObjectUrl(
  config: ObjectStorageConfig,
  key: string,
): string {
  const { origin } = resolveGoogleEndpoint(config);
  return `${origin}${encodeGoogleObjectPath(config.bucket, key)}`;
}

export function firebaseDownloadUrl(
  bucket: string,
  key: string,
  downloadToken?: string,
): string {
  const cleanBucket = cleanGoogleBucket(bucket);
  const cleanKey = key.replace(/^\/+/, "");
  const base = `https://firebasestorage.googleapis.com/v0/b/${uriEncode(cleanBucket)}/o/${uriEncode(cleanKey)}?alt=media`;
  return downloadToken ? `${base}&token=${uriEncode(downloadToken)}` : base;
}

export function extractServiceAccountEmail(secret: string): string | null {
  const trimmed = secret.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (
      typeof parsed.private_key === "string" &&
      parsed.private_key.includes("PRIVATE KEY") &&
      typeof parsed.client_email === "string" &&
      parsed.client_email.trim()
    ) {
      return parsed.client_email.trim();
    }
  } catch {
  }
  return null;
}

export function parseGoogleCredentials(
  accessKeyId: string,
  secretAccessKey: string,
): GoogleCredentials {
  const trimmedSecret = secretAccessKey.trim();
  if (trimmedSecret.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmedSecret) as Record<string, unknown>;
      if (
        typeof parsed.private_key === "string" &&
        parsed.private_key.includes("PRIVATE KEY")
      ) {
        const clientEmail =
          typeof parsed.client_email === "string" && parsed.client_email.trim()
            ? parsed.client_email.trim()
            : accessKeyId.trim();
        const tokenUri =
          typeof parsed.token_uri === "string" && parsed.token_uri.trim()
            ? parsed.token_uri.trim()
            : DEFAULT_GOOGLE_TOKEN_URI;
        return {
          kind: "service-account",
          clientEmail,
          privateKey: parsed.private_key.replace(/\\n/g, "\n"),
          tokenUri,
        };
      }
    } catch {
    }
  }
  if (
    trimmedSecret.includes("-----BEGIN") &&
    trimmedSecret.includes("PRIVATE KEY-----")
  ) {
    return {
      kind: "service-account",
      clientEmail: accessKeyId.trim(),
      privateKey: trimmedSecret.replace(/\\n/g, "\n"),
      tokenUri: DEFAULT_GOOGLE_TOKEN_URI,
    };
  }
  return {
    kind: "hmac",
    accessKeyId: accessKeyId.trim(),
    secretAccessKey: trimmedSecret,
  };
}

function googleTimestamps(now: Date): {
  dateStamp: string;
  amzDate: string;
} {
  const iso = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  return { dateStamp: iso.slice(0, 8), amzDate: `${iso.slice(0, 15)}Z` };
}

export function signGoogleServiceAccountJwt(
  creds: Extract<GoogleCredentials, { kind: "service-account" }>,
  now = new Date(),
): string {
  const iat = Math.floor(now.getTime() / 1000);
  const header = Buffer.from(
    JSON.stringify({ alg: "RS256", typ: "JWT" }),
    "utf8",
  ).toString("base64url");
  const claims = Buffer.from(
    JSON.stringify({
      iss: creds.clientEmail,
      scope: GOOGLE_STORAGE_SCOPE,
      aud: creds.tokenUri,
      iat,
      exp: iat + 3600,
    }),
    "utf8",
  ).toString("base64url");
  const signingInput = `${header}.${claims}`;
  const signature = createSign("RSA-SHA256")
    .update(signingInput, "utf8")
    .sign(creds.privateKey, "base64url");
  return `${signingInput}.${signature}`;
}

type CachedAccessToken = {
  token: string;
  expiresAtMs: number;
};

const tokenCacheByFetch = new WeakMap<
  S3FetchLike,
  Map<string, CachedAccessToken>
>();

export async function fetchGoogleOAuthToken(
  creds: Extract<GoogleCredentials, { kind: "service-account" }>,
  fetchImpl: S3FetchLike,
  now: Date,
  signal?: AbortSignal,
): Promise<string> {
  if (!creds.clientEmail) {
    throw new Error(
      "Service account email is required when authenticating with a private key",
    );
  }
  let cache = tokenCacheByFetch.get(fetchImpl);
  if (!cache) {
    cache = new Map();
    tokenCacheByFetch.set(fetchImpl, cache);
  }
  const cacheKey = `${creds.clientEmail}\0${creds.tokenUri}\0${sha256Hex(creds.privateKey).slice(0, 16)}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAtMs - 60_000 > now.getTime()) {
    return cached.token;
  }

  const assertion = signGoogleServiceAccountJwt(creds, now);
  const body = Buffer.from(
    `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${encodeURIComponent(assertion)}`,
    "utf8",
  );
  const res = await fetchImpl(creds.tokenUri, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "content-length": String(body.byteLength),
    },
    body,
    ...(signal ? { signal } : {}),
  });
  const text = await res.text().catch(() => "");
  if (res.status >= 300) {
    throw new Error(
      `Google OAuth2 token exchange failed: ${res.status} ${res.statusText}${text ? ` — ${text.slice(0, 200)}` : ""}`,
    );
  }
  let parsed: { access_token?: unknown; expires_in?: unknown };
  try {
    parsed = JSON.parse(text) as { access_token?: unknown; expires_in?: unknown };
  } catch {
    throw new Error("Google OAuth2 token response was not valid JSON");
  }
  if (typeof parsed.access_token !== "string" || !parsed.access_token) {
    throw new Error("Google OAuth2 token response omitted access_token");
  }
  const expiresInSec =
    typeof parsed.expires_in === "number" && Number.isFinite(parsed.expires_in)
      ? parsed.expires_in
      : 3600;
  cache.set(cacheKey, {
    token: parsed.access_token,
    expiresAtMs: now.getTime() + expiresInSec * 1000,
  });
  return parsed.access_token;
}

export function presignGoogleObjectUrl(input: {
  config: ObjectStorageConfig;
  secretAccessKey: string;
  key: string;
  now: Date;
  expiresInSeconds: number;
}): string {
  const { host, origin, region } = resolveGoogleEndpoint(input.config);
  const encodedPath = encodeGoogleObjectPath(input.config.bucket, input.key);
  const creds = parseGoogleCredentials(
    input.config.accessKeyId,
    input.secretAccessKey,
  );
  const { dateStamp, amzDate } = googleTimestamps(input.now);
  const expires = Math.max(
    1,
    Math.min(Math.floor(input.expiresInSeconds), GCS_V4_MAX_EXPIRES_SECONDS),
  );

  if (creds.kind === "hmac") {
    return presignGet({
      url: `${origin}${encodedPath}`,
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      region,
      service: "s3",
      dateStamp,
      amzDate,
      expiresInSeconds: expires,
    });
  }

  if (!creds.clientEmail) {
    throw new Error(
      "Service account email is required to sign Google Cloud Storage URLs",
    );
  }
  const scope = `${dateStamp}/${region}/storage/goog4_request`;
  const params: Array<[string, string]> = [
    ["X-Goog-Algorithm", GCS_V4_ALGORITHM],
    ["X-Goog-Credential", `${creds.clientEmail}/${scope}`],
    ["X-Goog-Date", amzDate],
    ["X-Goog-Expires", String(expires)],
    ["X-Goog-SignedHeaders", "host"],
  ];
  const canonicalQuery = params
    .map(([k, v]) => `${uriEncode(k)}=${uriEncode(v)}`)
    .join("&");
  const canonicalRequest = [
    "GET",
    encodedPath,
    canonicalQuery,
    `host:${host}`,
    "",
    "host",
    UNSIGNED_PAYLOAD,
  ].join("\n");
  const stringToSign = [
    GCS_V4_ALGORITHM,
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signature = createSign("RSA-SHA256")
    .update(stringToSign, "utf8")
    .sign(creds.privateKey, "hex");
  return `${origin}${encodedPath}?${canonicalQuery}&X-Goog-Signature=${signature}`;
}

export async function prepareGoogleXmlRequest(input: {
  config: ObjectStorageConfig;
  secretAccessKey: string;
  method: "PUT" | "DELETE" | "GET" | "HEAD";
  key: string;
  body?: Buffer;
  contentType?: string;
  now: Date;
  fetchImpl: S3FetchLike;
  signal?: AbortSignal;
}): Promise<{ url: string; headers: Record<string, string> }> {
  const { host, origin, region } = resolveGoogleEndpoint(input.config);
  const encodedPath = encodeGoogleObjectPath(input.config.bucket, input.key);
  const url = `${origin}${encodedPath}`;
  const creds = parseGoogleCredentials(
    input.config.accessKeyId,
    input.secretAccessKey,
  );

  if (creds.kind === "service-account") {
    const accessToken = await fetchGoogleOAuthToken(
      creds,
      input.fetchImpl,
      input.now,
      input.signal,
    );
    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
    };
    if (input.method === "PUT") {
      headers["content-length"] = String(input.body?.byteLength ?? 0);
      if (input.contentType) {
        headers["content-type"] = input.contentType;
      }
    }
    return { url, headers };
  }

  const { dateStamp, amzDate } = googleTimestamps(input.now);
  const headers: Record<string, string> = {
    host,
    "x-amz-date": amzDate,
    "x-amz-content-sha256": UNSIGNED_PAYLOAD,
  };
  if (input.contentType) {
    headers["content-type"] = input.contentType;
  }
  const signed = signRequest({
    method: input.method,
    url,
    headers,
    accessKeyId: creds.accessKeyId,
    secretAccessKey: creds.secretAccessKey,
    region,
    service: "s3",
    dateStamp,
    amzDate,
  });
  return { url, headers: signed.headers };
}

export function buildFirebaseMultipartUpload(input: {
  key: string;
  body: Buffer;
  contentType: string;
  downloadToken?: string;
}): { boundary: string; body: Buffer; downloadToken: string } {
  const downloadToken = input.downloadToken ?? randomUUID();
  const boundary = `jellybot_${randomUUID().replace(/-/g, "")}`;
  const cleanKey = input.key.replace(/^\/+/, "");
  const mime = input.contentType || "application/octet-stream";
  const metadataJson = JSON.stringify({
    name: cleanKey,
    contentType: mime,
    metadata: {
      firebaseStorageDownloadTokens: downloadToken,
    },
  });
  const preamble = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${metadataJson}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${mime}\r\n\r\n`,
    "utf8",
  );
  const epilogue = Buffer.from(`\r\n--${boundary}--`, "utf8");
  return {
    boundary,
    body: Buffer.concat([preamble, input.body, epilogue]),
    downloadToken,
  };
}
