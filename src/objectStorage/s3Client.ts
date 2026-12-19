import { randomUUID } from "node:crypto";
import type { ObjectStorageConfig } from "../settings/types.js";
import {
  azureObjectUrl,
  prepareAzureBlobRequest,
  presignAzureBlobGet,
  resolveAzureEndpoint,
} from "./azureBlob.js";
import {
  buildFirebaseMultipartUpload,
  cleanGoogleBucket,
  fetchGoogleOAuthToken,
  firebaseDownloadUrl,
  googleObjectUrl,
  isGoogleStorageProvider,
  parseGoogleCredentials,
  prepareGoogleXmlRequest,
  presignGoogleObjectUrl,
  resolveGoogleEndpoint,
} from "./googleCloud.js";
import { presignGet, signRequest, uriEncode } from "./s3SigV4.js";


export const S3_SERVICE = "s3";
export const PRESIGN_EXPIRES_SECONDS = 7 * 24 * 60 * 60;
export const S3_TIMEOUT_MS = 30_000;

export type S3EndpointInfo = {
  host: string;
  origin: string;
  region: string;
};

export function resolveEndpoint(config: ObjectStorageConfig): S3EndpointInfo {
  if (config.provider === "azure") {
    return resolveAzureEndpoint(config);
  }
  if (isGoogleStorageProvider(config.provider)) {
    return resolveGoogleEndpoint(config);
  }
  const region = config.region.trim();
  const bucket = config.bucket.trim();
  const custom = config.endpoint?.trim();
  const host = custom
    ? custom.replace(/^https?:\/\//, "").replace(/\/+$/, "")
    : config.provider === "tencent"
      ? `${bucket}.cos.${region}.myqcloud.com`
      : config.provider === "volcengine"
        ? `${bucket}.tos-s3-${region}.volces.com`
        : `${bucket}.s3.${region}.amazonaws.com`;
  return { host, origin: `https://${host}`, region };
}

export function objectUrl(config: ObjectStorageConfig, key: string): string {
  if (config.provider === "azure") {
    return azureObjectUrl(config, key);
  }
  if (isGoogleStorageProvider(config.provider)) {
    return googleObjectUrl(config, key);
  }
  const { origin } = resolveEndpoint(config);
  return `${origin}/${key.split("/").map((seg) => uriEncode(seg)).join("/")}`;
}

export function buildObjectKey(
  config: ObjectStorageConfig,
  ext: string,
  now = new Date(),
): string {
  const prefix = config.keyPrefix ?? "";
  const date = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  const cleanExt = ext.replace(/^\.+/, "").toLowerCase();
  return `${prefix}${date}/${randomUUID()}${cleanExt ? `.${cleanExt}` : ""}`;
}

function amzTimestamps(now = new Date()): {
  dateStamp: string;
  amzDate: string;
} {
  const iso = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  return { dateStamp: iso.slice(0, 8), amzDate: `${iso.slice(0, 15)}Z` };
}

export type S3FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: Buffer;
    signal?: AbortSignal;
  },
) => Promise<{ status: number; statusText: string; text(): Promise<string> }>;

export type S3ClientOptions = {
  config: ObjectStorageConfig;
  secretAccessKey: string;
  fetchImpl?: S3FetchLike;
  now?: () => Date;
};

export type S3PutResult = {
  key: string;
  url: string;
};

export class S3Error extends Error {
  readonly status: number;
  constructor(
    message: string,
    status: number,
    readonly bodyText?: string,
  ) {
    super(message);
    this.name = "S3Error";
    this.status = status;
  }
}

async function s3Fetch(
  opts: S3ClientOptions,
  method: "PUT" | "DELETE" | "GET" | "HEAD",
  key: string,
  init: { body?: Buffer; contentType?: string; signal?: AbortSignal } = {},
): Promise<{ status: number; bodyText: string; url: string }> {
  const { config } = opts;
  const now = opts.now?.() ?? new Date();
  const fetchImpl = opts.fetchImpl ?? defaultFetch;
  const timeout = AbortSignal.timeout(S3_TIMEOUT_MS);
  const signal = init.signal
    ? AbortSignal.any([init.signal, timeout])
    : timeout;
  let url: string;
  let requestHeaders: Record<string, string>;
  if (config.provider === "azure") {
    const prepared = prepareAzureBlobRequest({
      config,
      secretAccessKey: opts.secretAccessKey,
      method,
      key,
      ...(init.body ? { body: init.body } : {}),
      ...(init.contentType ? { contentType: init.contentType } : {}),
      now,
    });
    url = prepared.url;
    requestHeaders = prepared.headers;
  } else if (isGoogleStorageProvider(config.provider)) {
    const prepared = await prepareGoogleXmlRequest({
      config,
      secretAccessKey: opts.secretAccessKey,
      method,
      key,
      ...(init.body ? { body: init.body } : {}),
      ...(init.contentType ? { contentType: init.contentType } : {}),
      now,
      fetchImpl,
      signal,
    });
    url = prepared.url;
    requestHeaders = prepared.headers;
  } else {
    const { host, origin, region } = resolveEndpoint(config);
    const path = `/${key.split("/").map((seg) => uriEncode(seg)).join("/")}`;
    url = `${origin}${path}`;
    const { dateStamp, amzDate } = amzTimestamps(now);
    const headers: Record<string, string> = {
      host,
      "x-amz-date": amzDate,
      "x-amz-content-sha256": "UNSIGNED-PAYLOAD",
    };
    if (init.contentType) {
      headers["content-type"] = init.contentType;
    }
    const signed = signRequest({
      method,
      url,
      headers,
      accessKeyId: config.accessKeyId,
      secretAccessKey: opts.secretAccessKey,
      region,
      service: S3_SERVICE,
      dateStamp,
      amzDate,
    });
    requestHeaders = signed.headers;
  }
  const res = await fetchImpl(url, {
    method,
    headers: requestHeaders,
    ...(init.body ? { body: init.body } : {}),
    signal,
  });
  const bodyText = await res.text().catch(() => "");
  if (res.status >= 300) {
    throw new S3Error(
      `${method} ${key} failed: ${res.status} ${res.statusText}`,
      res.status,
      bodyText,
    );
  }
  return { status: res.status, bodyText, url };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
async function defaultFetch(
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: Buffer;
    signal?: AbortSignal;
  },
): Promise<{ status: number; statusText: string; text(): Promise<string> }> {
  const res = await (globalThis as any).fetch(url, {
    method: init.method,
    headers: init.headers,
    ...(init.body ? { body: new Uint8Array(init.body) } : {}),
    signal: init.signal,
  });
  return {
    status: res.status,
    statusText: res.statusText,
    text: () => res.text(),
  };
}

export async function putObject(
  opts: S3ClientOptions,
  key: string,
  body: Buffer,
  contentType: string,
  signal?: AbortSignal,
): Promise<S3PutResult> {
  if (
    opts.config.provider === "firebase" &&
    opts.config.urlMode === "public" &&
    !opts.config.endpoint?.trim()
  ) {
    const creds = parseGoogleCredentials(
      opts.config.accessKeyId,
      opts.secretAccessKey,
    );
    if (creds.kind === "service-account") {
      const fetchImpl = opts.fetchImpl ?? defaultFetch;
      const now = opts.now?.() ?? new Date();
      const timeout = AbortSignal.timeout(S3_TIMEOUT_MS);
      const reqSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const accessToken = await fetchGoogleOAuthToken(
        creds,
        fetchImpl,
        now,
        reqSignal,
      );
      const multipart = buildFirebaseMultipartUpload({
        key,
        body,
        contentType,
      });
      const cleanBucket = cleanGoogleBucket(opts.config.bucket);
      const uploadUrl = `https://storage.googleapis.com/upload/storage/v1/b/${uriEncode(cleanBucket)}/o?uploadType=multipart`;
      const res = await fetchImpl(uploadUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "content-type": `multipart/related; boundary=${multipart.boundary}`,
          "content-length": String(multipart.body.byteLength),
        },
        body: multipart.body,
        signal: reqSignal,
      });
      const bodyText = await res.text().catch(() => "");
      if (res.status >= 300) {
        throw new S3Error(
          `POST ${key} failed: ${res.status} ${res.statusText}`,
          res.status,
          bodyText,
        );
      }
      return {
        key,
        url: firebaseDownloadUrl(
          opts.config.bucket,
          key,
          multipart.downloadToken,
        ),
      };
    }
  }
  await s3Fetch(opts, "PUT", key, {
    body,
    contentType,
    ...(signal ? { signal } : {}),
  });
  const url = await buildModelUrl(opts, key);
  return { key, url };
}

export function presignObjectUrl(
  opts: S3ClientOptions,
  key: string,
  expiresInSeconds = PRESIGN_EXPIRES_SECONDS,
): string {
  const { config } = opts;
  const now = opts.now?.() ?? new Date();
  if (config.provider === "azure") {
    return presignAzureBlobGet({
      config,
      secretAccessKey: opts.secretAccessKey,
      key,
      now,
      expiresInSeconds,
    });
  }
  if (isGoogleStorageProvider(config.provider)) {
    return presignGoogleObjectUrl({
      config,
      secretAccessKey: opts.secretAccessKey,
      key,
      now,
      expiresInSeconds,
    });
  }
  const { origin, region } = resolveEndpoint(config);
  const path = `/${key.split("/").map((seg) => uriEncode(seg)).join("/")}`;
  const { dateStamp, amzDate } = amzTimestamps(now);
  return presignGet({
    url: `${origin}${path}`,
    accessKeyId: config.accessKeyId,
    secretAccessKey: opts.secretAccessKey,
    region,
    service: S3_SERVICE,
    dateStamp,
    amzDate,
    expiresInSeconds,
  });
}

export async function buildModelUrl(
  opts: S3ClientOptions,
  key: string,
): Promise<string> {
  const { config } = opts;
  if (config.urlMode === "public") {
    return objectUrl(config, key);
  }
  return presignObjectUrl(opts, key);
}

export async function testConnection(
  opts: S3ClientOptions,
  signal?: AbortSignal,
): Promise<void> {
  const { config } = opts;
  const key = `${config.keyPrefix ?? ""}_jellybot_probe_${randomUUID()}.txt`;
  await s3Fetch(opts, "PUT", key, {
    body: Buffer.from("jellybot-probe", "utf8"),
    contentType: "text/plain",
    ...(signal ? { signal } : {}),
  });
  try {
    await s3Fetch(opts, "DELETE", key, ...(signal ? [{ signal }] : []));
  } catch {
  }
}
