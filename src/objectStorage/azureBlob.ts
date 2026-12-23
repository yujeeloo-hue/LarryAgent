import { createHmac } from "node:crypto";
import type { ObjectStorageConfig } from "../settings/types.js";
import { uriEncode } from "./s3SigV4.js";

export const AZURE_STORAGE_VERSION = "2022-11-02";

export type AzureEndpointInfo = {
  host: string;
  origin: string;
  region: string;
};

export function resolveAzureEndpoint(
  config: ObjectStorageConfig,
): AzureEndpointInfo {
  const account = config.accessKeyId.trim().toLowerCase();
  const custom = config.endpoint?.trim();
  const host = custom
    ? custom.replace(/^https?:\/\//, "").replace(/\/+$/, "")
    : `${account}.blob.core.windows.net`;
  return { host, origin: `https://${host}`, region: config.region.trim() };
}

export function encodeAzureBlobPath(container: string, key: string): string {
  const encodedContainer = uriEncode(container.trim());
  const cleanKey = key.replace(/^\/+/, "");
  const encodedKey = cleanKey
    .split("/")
    .map((seg) => uriEncode(seg))
    .join("/");
  return `/${encodedContainer}/${encodedKey}`;
}

export function azureObjectUrl(
  config: ObjectStorageConfig,
  key: string,
): string {
  const { origin } = resolveAzureEndpoint(config);
  return `${origin}${encodeAzureBlobPath(config.bucket, key)}`;
}

export function isAzureSasToken(secret: string): boolean {
  const trimmed = secret.trim().replace(/^\?/, "");
  if (!trimmed.includes("&")) return false;
  const params = new URLSearchParams(trimmed);
  return Boolean(params.get("sig") && params.get("sv"));
}

export function stripLeadingQuestionMark(sas: string): string {
  return sas.trim().replace(/^\?/, "");
}

function compareCodePoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalizeMsHeaders(headers: Record<string, string>): string {
  const merged = new Map<string, string[]>();
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    const key = rawKey.trim().toLowerCase();
    if (!key.startsWith("x-ms-")) continue;
    const val = rawVal.trim().replace(/\s+/g, " ");
    const list = merged.get(key);
    if (list) list.push(val);
    else merged.set(key, [val]);
  }
  const keys = Array.from(merged.keys()).sort(compareCodePoints);
  return keys.map((key) => `${key}:${merged.get(key)!.join(",")}\n`).join("");
}

function canonicalizeResource(
  accountName: string,
  encodedPath: string,
  query?: Record<string, string | string[]>,
): string {
  const path = encodedPath.startsWith("/") ? encodedPath : `/${encodedPath}`;
  let out = `/${accountName.trim().toLowerCase()}${path}`;
  if (!query) return out;
  const merged = new Map<string, string[]>();
  for (const [rawKey, rawVal] of Object.entries(query)) {
    const key = rawKey.trim().toLowerCase();
    const values = Array.isArray(rawVal) ? rawVal : [rawVal];
    const list = merged.get(key) ?? [];
    for (const v of values) list.push(v);
    merged.set(key, list);
  }
  const keys = Array.from(merged.keys()).sort(compareCodePoints);
  for (const key of keys) {
    const vals = merged.get(key)!.slice().sort(compareCodePoints);
    out += `\n${key}:${vals.join(",")}`;
  }
  return out;
}

export function buildAzureSharedKeyStringToSign(input: {
  method: string;
  accountName: string;
  encodedPath: string;
  headers: Record<string, string>;
  query?: Record<string, string | string[]>;
}): string {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers)) {
    lower[k.trim().toLowerCase()] = v;
  }
  const rawLen = (lower["content-length"] ?? "").trim();
  const contentLength = rawLen === "0" ? "" : rawLen;
  const date = lower["x-ms-date"] ? "" : (lower["date"] ?? "");
  const standard = [
    input.method.toUpperCase(),
    lower["content-encoding"] ?? "",
    lower["content-language"] ?? "",
    contentLength,
    lower["content-md5"] ?? "",
    lower["content-type"] ?? "",
    date,
    lower["if-modified-since"] ?? "",
    lower["if-match"] ?? "",
    lower["if-none-match"] ?? "",
    lower["if-unmodified-since"] ?? "",
    lower["range"] ?? "",
  ];
  return (
    standard.join("\n") +
    "\n" +
    canonicalizeMsHeaders(lower) +
    canonicalizeResource(input.accountName, input.encodedPath, input.query)
  );
}

export function signAzureSharedKey(input: {
  method: string;
  accountName: string;
  accountKey: string;
  encodedPath: string;
  headers: Record<string, string>;
  query?: Record<string, string | string[]>;
}): string {
  const stringToSign = buildAzureSharedKeyStringToSign(input);
  const keyBytes = Buffer.from(input.accountKey.trim(), "base64");
  const signature = createHmac("sha256", keyBytes)
    .update(stringToSign, "utf8")
    .digest("base64");
  return `SharedKey ${input.accountName.trim().toLowerCase()}:${signature}`;
}

export function prepareAzureBlobRequest(input: {
  config: ObjectStorageConfig;
  secretAccessKey: string;
  method: "PUT" | "DELETE" | "GET" | "HEAD";
  key: string;
  body?: Buffer;
  contentType?: string;
  now: Date;
}): { url: string; headers: Record<string, string> } {
  const { origin } = resolveAzureEndpoint(input.config);
  const encodedPath = encodeAzureBlobPath(input.config.bucket, input.key);
  const baseUrl = `${origin}${encodedPath}`;
  const headers: Record<string, string> = {};
  if (input.method === "PUT") {
    headers["x-ms-blob-type"] = "BlockBlob";
    headers["content-length"] = String(input.body?.byteLength ?? 0);
    if (input.contentType) {
      headers["content-type"] = input.contentType;
    }
  }
  if (isAzureSasToken(input.secretAccessKey)) {
    return {
      url: `${baseUrl}?${stripLeadingQuestionMark(input.secretAccessKey)}`,
      headers,
    };
  }
  headers["x-ms-date"] = input.now.toUTCString();
  headers["x-ms-version"] = AZURE_STORAGE_VERSION;
  headers["Authorization"] = signAzureSharedKey({
    method: input.method,
    accountName: input.config.accessKeyId,
    accountKey: input.secretAccessKey,
    encodedPath,
    headers,
  });
  return { url: baseUrl, headers };
}

export function presignAzureBlobGet(input: {
  config: ObjectStorageConfig;
  secretAccessKey: string;
  key: string;
  now: Date;
  expiresInSeconds: number;
}): string {
  const { origin } = resolveAzureEndpoint(input.config);
  const container = input.config.bucket.trim();
  const cleanKey = input.key.replace(/^\/+/, "");
  const encodedPath = encodeAzureBlobPath(container, cleanKey);
  const baseUrl = `${origin}${encodedPath}`;
  if (isAzureSasToken(input.secretAccessKey)) {
    return `${baseUrl}?${stripLeadingQuestionMark(input.secretAccessKey)}`;
  }
  const accountName = input.config.accessKeyId.trim().toLowerCase();
  const expiry = new Date(
    input.now.getTime() + Math.floor(input.expiresInSeconds) * 1000,
  )
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
  const canonicalizedResource = `/blob/${accountName}/${container}/${cleanKey}`;
  const stringToSign = [
    "r",
    "",
    expiry,
    canonicalizedResource,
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
  const keyBytes = Buffer.from(input.secretAccessKey.trim(), "base64");
  const signature = createHmac("sha256", keyBytes)
    .update(stringToSign, "utf8")
    .digest("base64");
  const url = new URL(baseUrl);
  url.searchParams.set("sv", AZURE_STORAGE_VERSION);
  url.searchParams.set("spr", "https");
  url.searchParams.set("se", expiry);
  url.searchParams.set("sr", "b");
  url.searchParams.set("sp", "r");
  url.searchParams.set("sig", signature);
  return url.toString();
}
