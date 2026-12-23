import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { DEFAULT_UPDATE_SERVER_URL } from "../settings/updateServerUrl.js";
import type {
  OfficialPluginCatalogItem,
  OfficialPluginCatalogSnapshot,
  PluginInstallPreview,
  PluginInstallPreviewRequest,
  PreparedOfficialPluginInstall,
} from "./types.js";

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024; // 100 MiB safety cap
const MAX_ICON_BYTES = 350 * 1024; // 350 KiB icon safety cap
const MAX_REDIRECTS = 5;
const CATALOG_TIMEOUT_MS = 12_000;
const ICON_TIMEOUT_MS = 6_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const CACHE_TTL_MS = 60_000;
const MAX_ICON_CACHE_ENTRIES = 64;
const STAGE_MAX_AGE_MS = 30 * 60_000;

const ALLOWED_ICON_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function resolveOfficialPluginCatalogUrls(updateServerUrl?: string): {
  origin: string;
  host: string;
  apiUrl: string;
  pageUrl: string;
} {
  const base =
    typeof updateServerUrl === "string" && updateServerUrl.trim()
      ? updateServerUrl.trim()
      : DEFAULT_UPDATE_SERVER_URL;
  let parsed: URL;
  try {
    parsed = new URL(base);
  } catch {
    parsed = new URL(DEFAULT_UPDATE_SERVER_URL);
  }
  if (parsed.protocol !== "https:") {
    parsed = new URL(DEFAULT_UPDATE_SERVER_URL);
  }
  const origin = parsed.origin;
  return {
    origin,
    host: parsed.host,
    apiUrl: new URL("/api/public/plugins", origin).href,
    pageUrl: new URL("/plugins/", origin).href,
  };
}

function resolveHttpsUrl(
  raw: unknown,
  origin: string,
  options: { allowRelativePrefix?: string } = {},
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1000) return null;
  let parsed: URL;
  try {
    if (
      options.allowRelativePrefix &&
      trimmed.startsWith(options.allowRelativePrefix)
    ) {
      parsed = new URL(trimmed, origin);
    } else {
      parsed = new URL(trimmed);
    }
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  return parsed.href;
}

function normalizeCatalogItem(
  raw: unknown,
  origin: string,
): OfficialPluginCatalogItem | null {
  if (!isRecord(raw)) return null;
  const slug =
    typeof raw.slug === "string" ? raw.slug.trim().toLowerCase() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const version = typeof raw.version === "string" ? raw.version.trim() : "";
  if (!SLUG_RE.test(slug) || !name || !version) return null;

  const url = resolveHttpsUrl(raw.url, origin, {
    allowRelativePrefix: "/download/",
  });
  if (!url) return null;

  const summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
  const author =
    typeof raw.author === "string" && raw.author.trim()
      ? raw.author.trim()
      : "Larry Team";
  const size = typeof raw.size === "string" ? raw.size.trim() : "";

  const sizeBytesRaw = raw.sizeBytes;
  const sizeBytes =
    typeof sizeBytesRaw === "number" &&
    Number.isFinite(sizeBytesRaw) &&
    sizeBytesRaw > 0 &&
    sizeBytesRaw <= MAX_ARCHIVE_BYTES
      ? Math.floor(sizeBytesRaw)
      : undefined;

  const shaRaw =
    typeof raw.sha256 === "string"
      ? raw.sha256.trim().toLowerCase().replace(/^sha256:/, "")
      : "";
  const sha256 = SHA256_RE.test(shaRaw) ? shaRaw : undefined;

  const iconUrl =
    resolveHttpsUrl(raw.iconUrl, origin, {
      allowRelativePrefix: "/api/public/plugins/",
    }) ?? undefined;

  const repoUrl = resolveHttpsUrl(raw.repoUrl, origin) ?? undefined;
  const updatedAt =
    typeof raw.updatedAt === "string" && raw.updatedAt.trim()
      ? raw.updatedAt.trim()
      : undefined;

  return {
    slug,
    name,
    summary,
    author,
    version,
    size,
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    url,
    ...(sha256 ? { sha256 } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    ...(repoUrl ? { repoUrl } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

function isSafeIconBuffer(contentType: string, buf: Buffer): boolean {
  if (buf.length === 0 || buf.length > MAX_ICON_BYTES) return false;
  if (contentType === "image/png") {
    return (
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  if (contentType === "image/jpeg") {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (contentType === "image/webp") {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  if (contentType === "image/svg+xml") {
    const text = buf.toString("utf8").replace(/^\uFEFF/, "").trim();
    if (!/^<(?:svg|\?xml)\b/i.test(text) || !/<svg\b/i.test(text)) return false;
    if (/<script\b/i.test(text)) return false;
    if (/<foreignObject\b/i.test(text)) return false;
    if (/javascript\s*:/i.test(text)) return false;
    if (/\son[a-z]+\s*=/i.test(text)) return false;
    return true;
  }
  return false;
}

async function fetchHttpsWithRedirects(
  url: string,
  options: {
    fetchFn: typeof fetch;
    headers?: Record<string, string>;
    timeoutMs: number;
  },
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  let currentUrl = url;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      let parsed: URL;
      try {
        parsed = new URL(currentUrl);
      } catch {
        throw new Error(`Invalid URL: ${currentUrl}`);
      }
      if (parsed.protocol !== "https:") {
        throw new Error("Official plugin downloads must use https://.");
      }
      if (parsed.username || parsed.password) {
        throw new Error("Official plugin URLs must not contain credentials.");
      }

      const res = await options.fetchFn(parsed.href, {
        method: "GET",
        ...(options.headers ? { headers: options.headers } : {}),
        redirect: "manual",
        signal: controller.signal,
      });

      if (
        res.status === 301 ||
        res.status === 302 ||
        res.status === 303 ||
        res.status === 307 ||
        res.status === 308
      ) {
        const location = res.headers.get("location");
        if (!location) {
          throw new Error(`Redirect (${res.status}) missing Location header.`);
        }
        try {
          await res.body?.cancel();
        } catch {
          // Ignore body cancel errors on redirect.
        }
        currentUrl = new URL(location, parsed.href).href;
        continue;
      }

      return res;
    }
    throw new Error("Too many redirects while fetching official plugin.");
  } finally {
    clearTimeout(timer);
  }
}

async function readResponseBufferCapped(
  res: Response,
  maxBytes: number,
): Promise<Buffer> {
  const contentLen = Number(res.headers.get("content-length"));
  if (Number.isFinite(contentLen) && contentLen > maxBytes) {
    throw new Error(`Response exceeds size limit (${maxBytes} bytes).`);
  }
  if (!res.body) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new Error(`Response exceeds size limit (${maxBytes} bytes).`);
    }
    return Buffer.from(ab);
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      total += chunk.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`Response exceeds size limit (${maxBytes} bytes).`);
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

async function fetchIconDataUri(
  iconUrl: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<string | null> {
  try {
    const res = await fetchHttpsWithRedirects(iconUrl, {
      fetchFn,
      headers: { Accept: "image/svg+xml,image/png,image/webp,image/jpeg,*/*;q=0.5" },
      timeoutMs,
    });
    if (!res.ok) return null;
    const rawType = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!ALLOWED_ICON_MIMES.has(rawType)) return null;
    const buf = await readResponseBufferCapped(res, MAX_ICON_BYTES);
    if (!isSafeIconBuffer(rawType, buf)) return null;
    return `data:${rawType};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

export async function downloadOfficialPluginArchive(options: {
  item: OfficialPluginCatalogItem;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  tempDir?: string;
}): Promise<{
  stagePath: string;
  sha256: string;
  sha256Verified: boolean;
  sizeBytes: number;
}> {
  const fetchFn = options.fetchFn ?? fetch;
  const maxBytes = options.maxBytes ?? MAX_ARCHIVE_BYTES;
  const timeoutMs = options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  const dir = options.tempDir ?? join(tmpdir(), "larry-official-plugins");
  await mkdir(dir, { recursive: true });
  const stagePath = join(dir, `${options.item.slug}-${randomUUID()}.zip`);

  let res: Response;
  try {
    res = await fetchHttpsWithRedirects(options.item.url, {
      fetchFn,
      headers: { Accept: "application/zip,application/octet-stream,*/*" },
      timeoutMs,
    });
  } catch (err) {
    throw new Error(
      `Failed to download ${options.item.name}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  if (!res.ok) {
    throw new Error(
      `Failed to download ${options.item.name}: server responded with HTTP ${res.status}.`,
    );
  }

  const contentLen = Number(res.headers.get("content-length"));
  if (Number.isFinite(contentLen) && contentLen > maxBytes) {
    throw new Error(`Archive exceeds 100 MiB size limit.`);
  }

  const hash = createHash("sha256");
  const ws = createWriteStream(stagePath);
  let totalBytes = 0;

  try {
    if (res.body) {
      const reader = res.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = Buffer.from(
            value.buffer,
            value.byteOffset,
            value.byteLength,
          );
          totalBytes += chunk.length;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new Error(`Archive exceeds 100 MiB size limit.`);
          }
          hash.update(chunk);
          if (!ws.write(chunk)) {
            await once(ws, "drain");
          }
        }
      } finally {
        reader.releaseLock();
      }
    } else {
      const buf = Buffer.from(await res.arrayBuffer());
      totalBytes = buf.length;
      if (totalBytes > maxBytes) {
        throw new Error(`Archive exceeds 100 MiB size limit.`);
      }
      hash.update(buf);
      ws.write(buf);
    }

    ws.end();
    await once(ws, "finish");

    if (totalBytes <= 0) {
      throw new Error("Downloaded plugin archive is empty.");
    }

    if (
      typeof options.item.sizeBytes === "number" &&
      options.item.sizeBytes > 0 &&
      totalBytes !== options.item.sizeBytes
    ) {
      throw new Error(
        `Archive size mismatch for ${options.item.name}: expected ${options.item.sizeBytes} bytes, got ${totalBytes} bytes.`,
      );
    }

    const actualSha256 = hash.digest("hex");
    if (options.item.sha256 && actualSha256 !== options.item.sha256) {
      throw new Error(
        `SHA-256 verification failed for ${options.item.name}. Expected ${options.item.sha256.slice(0, 12)}, got ${actualSha256.slice(0, 12)}.`,
      );
    }

    return {
      stagePath,
      sha256: actualSha256,
      sha256Verified: Boolean(options.item.sha256),
      sizeBytes: totalBytes,
    };
  } catch (err) {
    ws.destroy();
    await rm(stagePath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export type OfficialPluginCatalogServiceDeps = {
  getUpdateServerUrl: () => Promise<string>;
  previewInstall: (req: PluginInstallPreviewRequest) => Promise<PluginInstallPreview>;
  fetchFn?: typeof fetch;
  now?: () => number;
  tempDir?: string;
};

export type OfficialPluginCatalogService = {
  listCatalog: (options?: { force?: boolean }) => Promise<OfficialPluginCatalogSnapshot>;
  prepareInstall: (req: {
    slug: string;
    upgradeDir?: string;
  }) => Promise<PreparedOfficialPluginInstall>;
  discardPrepared: (stagePath: string) => Promise<boolean>;
  cleanupAll: () => Promise<void>;
};

export function createOfficialPluginCatalogService(
  deps: OfficialPluginCatalogServiceDeps,
): OfficialPluginCatalogService {
  const fetchFn = deps.fetchFn ?? fetch;
  const now = deps.now ?? Date.now;
  let cached: {
    at: number;
    origin: string;
    snapshot: OfficialPluginCatalogSnapshot;
  } | null = null;
  const iconCache = new Map<string, string>();
  const stagedFiles = new Map<string, number>();

  const rememberIcon = (url: string, dataUri: string): void => {
    if (iconCache.has(url)) iconCache.delete(url);
    iconCache.set(url, dataUri);
    while (iconCache.size > MAX_ICON_CACHE_ENTRIES) {
      const oldest = iconCache.keys().next().value;
      if (oldest) iconCache.delete(oldest);
      else break;
    }
  };

  const sweepStaleStages = async (): Promise<void> => {
    const cutoff = now() - STAGE_MAX_AGE_MS;
    const stale: string[] = [];
    for (const [path, createdAt] of stagedFiles) {
      if (createdAt < cutoff) stale.push(path);
    }
    for (const path of stale) {
      stagedFiles.delete(path);
      await rm(path, { force: true }).catch(() => undefined);
    }
  };

  const listCatalog = async (
    options?: { force?: boolean },
  ): Promise<OfficialPluginCatalogSnapshot> => {
    const serverUrl = await deps.getUpdateServerUrl().catch(() => DEFAULT_UPDATE_SERVER_URL);
    const urls = resolveOfficialPluginCatalogUrls(serverUrl);
    if (
      !options?.force &&
      cached &&
      cached.origin === urls.origin &&
      now() - cached.at < CACHE_TTL_MS
    ) {
      return cached.snapshot;
    }

    const res = await fetchHttpsWithRedirects(urls.apiUrl, {
      fetchFn,
      headers: { Accept: "application/json" },
      timeoutMs: CATALOG_TIMEOUT_MS,
    });
    if (!res.ok) {
      throw new Error(
        `Failed to fetch official plugins from ${urls.host} (HTTP ${res.status}).`,
      );
    }

    const text = (await readResponseBufferCapped(res, 2 * 1024 * 1024)).toString("utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`Invalid JSON from ${urls.host} plugins catalog.`);
    }

    const rawItems =
      isRecord(parsed) && Array.isArray(parsed.items) ? parsed.items : [];
    const seen = new Set<string>();
    const items: OfficialPluginCatalogItem[] = [];
    for (const rawItem of rawItems) {
      const normalized = normalizeCatalogItem(rawItem, urls.origin);
      if (!normalized || seen.has(normalized.slug)) continue;
      seen.add(normalized.slug);
      items.push(normalized);
    }

    // Fetch icons in parallel as safe data: URIs (strictly compatible with renderer CSP)
    await Promise.all(
      items.map(async (item) => {
        if (!item.iconUrl) return;
        const hit = iconCache.get(item.iconUrl);
        if (hit) {
          item.iconDataUri = hit;
          return;
        }
        const dataUri = await fetchIconDataUri(item.iconUrl, fetchFn, ICON_TIMEOUT_MS);
        if (dataUri) {
          rememberIcon(item.iconUrl, dataUri);
          item.iconDataUri = dataUri;
        }
      }),
    );

    const updatedAt =
      isRecord(parsed) && typeof parsed.updatedAt === "string"
        ? parsed.updatedAt
        : null;

    const snapshot: OfficialPluginCatalogSnapshot = {
      items,
      updatedAt,
      catalogHost: urls.host,
      catalogPageUrl: urls.pageUrl,
    };

    cached = { at: now(), origin: urls.origin, snapshot };
    return snapshot;
  };

  const prepareInstall = async (req: {
    slug: string;
    upgradeDir?: string;
  }): Promise<PreparedOfficialPluginInstall> => {
    await sweepStaleStages();
    const slug = req.slug.trim().toLowerCase();
    if (!SLUG_RE.test(slug)) {
      throw new Error(`Invalid official plugin slug: "${req.slug}".`);
    }

    let snapshot = await listCatalog();
    let item = snapshot.items.find((entry) => entry.slug === slug);
    if (!item) {
      snapshot = await listCatalog({ force: true });
      item = snapshot.items.find((entry) => entry.slug === slug);
    }
    if (!item) {
      throw new Error(`Official plugin "${slug}" was not found on ${snapshot.catalogHost}.`);
    }

    const downloaded = await downloadOfficialPluginArchive({
      item,
      fetchFn,
      ...(deps.tempDir ? { tempDir: deps.tempDir } : {}),
    });

    const absStagePath = resolve(downloaded.stagePath);
    stagedFiles.set(absStagePath, now());

    try {
      const preview = await deps.previewInstall({
        source: "archive",
        sourcePath: absStagePath,
        ...(req.upgradeDir?.trim() ? { upgradeDir: req.upgradeDir.trim() } : {}),
      });
      if (!preview.logoDataUri && item.iconDataUri) {
        preview.logoDataUri = item.iconDataUri;
      }
      return {
        slug: item.slug,
        stagePath: absStagePath,
        sha256: downloaded.sha256,
        sha256Verified: downloaded.sha256Verified,
        sizeBytes: downloaded.sizeBytes,
        catalogHost: snapshot.catalogHost,
        preview,
      };
    } catch (err) {
      stagedFiles.delete(absStagePath);
      await rm(absStagePath, { force: true }).catch(() => undefined);
      throw err;
    }
  };

  const discardPrepared = async (stagePath: string): Promise<boolean> => {
    const abs = resolve(stagePath);
    if (!stagedFiles.has(abs)) return false;
    stagedFiles.delete(abs);
    await rm(abs, { force: true }).catch(() => undefined);
    return true;
  };

  const cleanupAll = async (): Promise<void> => {
    const paths = [...stagedFiles.keys()];
    stagedFiles.clear();
    await Promise.all(
      paths.map((p) => rm(p, { force: true }).catch(() => undefined)),
    );
  };

  return {
    listCatalog,
    prepareInstall,
    discardPrepared,
    cleanupAll,
  };
}
