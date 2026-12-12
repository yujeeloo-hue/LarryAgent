import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { decryptHubSecret, encryptHubSecret } from "./tokenHubCipher.js";
import { normalizeProviderBaseUrl } from "./providerApiOptions.js";

interface StmtSync {
  run(...params: unknown[]): { changes: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}
interface DbSync {
  exec(sql: string): void;
  prepare(sql: string): StmtSync;
  close(): void;
}

let DatabaseSync: (new (path: string) => DbSync) | null | undefined;
function loadDatabaseSync(): (new (path: string) => DbSync) | null {
  if (DatabaseSync !== undefined) return DatabaseSync;
  try {
    const require = createRequire(import.meta.url);
    const mod = require("node:sqlite") as { DatabaseSync: new (path: string) => DbSync };
    DatabaseSync = mod.DatabaseSync;
  } catch {
    DatabaseSync = null;
  }
  return DatabaseSync;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS profile (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  match_key TEXT NOT NULL,
  secret_nonce TEXT NOT NULL,
  secret_cipher TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS device_profile (
  device_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  PRIMARY KEY (device_id, profile_id)
);
`;

export type ImageGenHubApiProtocol = "auto" | "openai_images" | "gemini";
export type ImageGenHubImageInput = "base64" | "url";

export type ImageGenHubConfig = {
  baseUrl: string;
  modelId: string;
  apiKey: string;
  apiProtocol?: ImageGenHubApiProtocol;
  rawEndpoint: boolean;
  watermark?: boolean;
  imageInput?: ImageGenHubImageInput;
};

export type ImageGenHubPublicConfig = Omit<ImageGenHubConfig, "apiKey">;

export type ImageGenHubPublicProfile = {
  id: string;
  name: string;
  config: ImageGenHubPublicConfig;
  apiKeyConfigured: boolean;
  createdAt: number;
};

export type ImageGenHubSnapshot = {
  profiles: ImageGenHubPublicProfile[];
  deviceProfileIds: Record<string, string[]>;
};

export type ImageGenHubProfileInput = {
  name: string;
  config: ImageGenHubConfig;
};

export type ImageGenHubUpdatePatch = {
  name?: string;
  config?: ImageGenHubConfig;
};

export type ImageGenHubTransferProfile = {
  id: string;
  name: string;
  config: ImageGenHubConfig;
};

type ProfileRow = {
  id: string;
  name: string;
  match_key: string;
  secret_nonce: string;
  secret_cipher: string;
  created_at: number;
};

const LIMITS = { name: 80, baseUrl: 500, modelId: 200, apiKey: 4096 };
const LOCAL_HTTP_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i;

export function imageGenMatchKey(config: Pick<ImageGenHubConfig, "baseUrl" | "modelId">): string {
  return `${normalizeProviderBaseUrl(config.baseUrl, false).toLowerCase()}\0${config.modelId.trim()}`;
}

export function normalizeImageGenHubApiProtocol(value: unknown): ImageGenHubApiProtocol | undefined {
  if (value === "auto" || value === "openai_images" || value === "gemini") return value;
  return undefined;
}

export function normalizeImageGenHubConfig(
  value: unknown,
  options: { allowEmptyApiKey?: boolean } = {},
): ImageGenHubConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Image generation settings are required.");
  }
  const raw = value as Record<string, unknown>;
  const rawEndpoint = raw.rawEndpoint === true;
  const rawBaseUrl = typeof raw.baseUrl === "string" ? raw.baseUrl : "";
  const baseUrl = normalizeProviderBaseUrl(rawBaseUrl, rawEndpoint);
  if (!baseUrl || baseUrl.length > LIMITS.baseUrl || !/^https?:\/\//i.test(baseUrl)) {
    throw new Error("Enter a valid http(s) base URL.");
  }
  const modelId = typeof raw.modelId === "string" ? raw.modelId.trim() : "";
  if (!modelId) throw new Error("Model ID is required.");
  if (modelId.length > LIMITS.modelId) throw new Error("Model ID is too long.");
  const apiKey = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
  if (apiKey.length > LIMITS.apiKey) throw new Error("API key is too long.");
  if (!options.allowEmptyApiKey && !LOCAL_HTTP_RE.test(baseUrl) && !apiKey) {
    throw new Error("API key required — local servers can leave it empty.");
  }
  if (raw.apiProtocol !== undefined && raw.apiProtocol !== "" && normalizeImageGenHubApiProtocol(raw.apiProtocol) === undefined) {
    throw new Error("Unsupported image generation API protocol.");
  }
  const apiProtocol = normalizeImageGenHubApiProtocol(raw.apiProtocol);
  const imageInput = raw.imageInput === "base64" || raw.imageInput === "url" ? raw.imageInput : undefined;
  return {
    baseUrl,
    modelId,
    apiKey,
    ...(apiProtocol ? { apiProtocol } : {}),
    rawEndpoint,
    ...(typeof raw.watermark === "boolean" ? { watermark: raw.watermark } : {}),
    ...(imageInput ? { imageInput } : {}),
  };
}

export class ImageGenHubStore {
  readonly dbPath: string;
  private readonly keyPath: string;
  private db: DbSync | null = null;
  private key: Uint8Array | null = null;
  private loadError: string | null = null;

  constructor(dataDir: string) {
    this.dbPath = join(dataDir, "image-gen-hub.db");
    this.keyPath = join(dataDir, "image-gen-hub.key");
    try {
      mkdirSync(dataDir, { recursive: true });
      const Ctor = loadDatabaseSync();
      if (!Ctor) {
        this.loadError = "node:sqlite unavailable (Node < 22.13?)";
        console.warn(`[jellybot-relay] image gen hub disabled: ${this.loadError}`);
        return;
      }
      this.key = loadOrCreateKey(this.keyPath);
      this.db = new Ctor(this.dbPath);
      this.db.exec(SCHEMA);
    } catch (err) {
      this.db = null;
      this.key = null;
      this.loadError = err instanceof Error ? err.message : String(err);
      console.warn(`[jellybot-relay] image gen hub disabled: ${this.loadError}`);
    }
  }

  get available(): boolean {
    return this.db !== null && this.key !== null;
  }

  get unavailableReason(): string | null {
    return this.available ? null : (this.loadError ?? "image gen hub store closed");
  }

  close(): void {
    this.db?.close();
    this.db = null;
    this.key = null;
  }

  snapshot(): ImageGenHubSnapshot {
    const db = this.requireDb();
    const profiles = (db.prepare(
      `SELECT id, name, match_key, secret_nonce, secret_cipher, created_at
       FROM profile ORDER BY created_at ASC, id ASC`,
    ).all() as ProfileRow[]).map((row) => this.toPublic(row));
    const deviceProfileIds: Record<string, string[]> = {};
    const links = db.prepare(
      "SELECT device_id, profile_id FROM device_profile ORDER BY device_id ASC, profile_id ASC",
    ).all() as Array<{ device_id: string; profile_id: string }>;
    for (const link of links) {
      const list = deviceProfileIds[link.device_id] ?? [];
      list.push(link.profile_id);
      deviceProfileIds[link.device_id] = list;
    }
    return { profiles, deviceProfileIds };
  }

  addProfiles(inputs: ImageGenHubProfileInput[]): ImageGenHubSnapshot {
    if (inputs.length < 1 || inputs.length > 64) throw new Error("Choose between 1 and 64 profiles.");
    const db = this.requireDb();
    const key = this.requireKey();
    let ts = Date.now();
    const insert = db.prepare(
      `INSERT INTO profile (id, name, match_key, secret_nonce, secret_cipher, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    db.exec("BEGIN");
    try {
      for (const input of inputs) {
        const name = normalizeName(input.name);
        const config = normalizeImageGenHubConfig(input.config);
        const id = randomUUID();
        const secret = encryptHubSecret(key, "image-gen-hub", id, JSON.stringify(config));
        insert.run(id, this.uniqueName(name, null), imageGenMatchKey(config), secret.nonce, secret.cipherText, ts, ts);
        ts += 1;
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return this.snapshot();
  }

  updateProfile(profileId: string, patch: ImageGenHubUpdatePatch): ImageGenHubSnapshot {
    const db = this.requireDb();
    if (patch.name === undefined && patch.config === undefined) return this.snapshot();
    const row = this.fullRow(profileId);
    const name = patch.name === undefined ? row.name : normalizeName(patch.name);
    const nextName = this.uniqueName(name, profileId);
    let matchKey = row.match_key;
    let nonce = row.secret_nonce;
    let cipher = row.secret_cipher;
    if (patch.config !== undefined) {
      const current = this.decryptConfig(row);
      const incoming = normalizeImageGenHubConfig(patch.config, { allowEmptyApiKey: true });
      const config: ImageGenHubConfig = {
        ...incoming,
        apiKey: incoming.apiKey || current.apiKey,
      };
      const secret = encryptHubSecret(this.requireKey(), "image-gen-hub", profileId, JSON.stringify(config));
      matchKey = imageGenMatchKey(config);
      nonce = secret.nonce;
      cipher = secret.cipherText;
    }
    const result = db.prepare(
      "UPDATE profile SET name = ?, match_key = ?, secret_nonce = ?, secret_cipher = ?, updated_at = ? WHERE id = ?",
    ).run(nextName, matchKey, nonce, cipher, Date.now(), profileId);
    if (Number(result.changes) !== 1) throw new Error("Profile not found.");
    return this.snapshot();
  }

  removeProfile(profileId: string): ImageGenHubSnapshot {
    const db = this.requireDb();
    db.exec("BEGIN");
    try {
      db.prepare("DELETE FROM device_profile WHERE profile_id = ?").run(profileId);
      const result = db.prepare("DELETE FROM profile WHERE id = ?").run(profileId);
      if (Number(result.changes) !== 1) throw new Error("Profile not found.");
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return this.snapshot();
  }

  getTransfer(profileId: string): ImageGenHubTransferProfile {
    const row = this.fullRow(profileId);
    return { id: row.id, name: row.name, config: this.decryptConfig(row) };
  }

  findByMatch(config: Pick<ImageGenHubConfig, "baseUrl" | "modelId">): ImageGenHubPublicProfile | null {
    const key = imageGenMatchKey(config);
    const row = this.requireDb().prepare(
      `SELECT id, name, match_key, secret_nonce, secret_cipher, created_at
       FROM profile WHERE match_key = ? ORDER BY created_at ASC, id ASC LIMIT 1`,
    ).get(key) as ProfileRow | undefined;
    return row ? this.toPublic(row) : null;
  }

  upsertByMatch(input: ImageGenHubProfileInput): {
    snapshot: ImageGenHubSnapshot;
    profileId: string;
    action: "added" | "overwritten";
  } {
    const name = normalizeName(input.name);
    const config = normalizeImageGenHubConfig(input.config, { allowEmptyApiKey: true });
    const existing = this.findByMatch(config);
    if (!existing) {
      const id = randomUUID();
      const now = Date.now();
      const secret = encryptHubSecret(this.requireKey(), "image-gen-hub", id, JSON.stringify(config));
      this.requireDb().prepare(
        `INSERT INTO profile (id, name, match_key, secret_nonce, secret_cipher, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, this.uniqueName(name, null), imageGenMatchKey(config), secret.nonce, secret.cipherText, now, now);
      return { snapshot: this.snapshot(), profileId: id, action: "added" };
    }
    this.updateProfile(existing.id, { name, config });
    return { snapshot: this.snapshot(), profileId: existing.id, action: "overwritten" };
  }

  assignProfile(deviceId: string, profileId: string): ImageGenHubSnapshot {
    const db = this.requireDb();
    if (!isDeviceId(deviceId)) throw new Error("Invalid device.");
    if (!db.prepare("SELECT id FROM profile WHERE id = ?").get(profileId)) throw new Error("Profile not found.");
    db.prepare("INSERT OR IGNORE INTO device_profile (device_id, profile_id) VALUES (?, ?)").run(deviceId, profileId);
    return this.snapshot();
  }

  unassignProfile(deviceId: string, profileId: string): ImageGenHubSnapshot {
    this.requireDb().prepare("DELETE FROM device_profile WHERE device_id = ? AND profile_id = ?")
      .run(deviceId, profileId);
    return this.snapshot();
  }

  private decryptConfig(row: ProfileRow): ImageGenHubConfig {
    const json = decryptHubSecret(this.requireKey(), "image-gen-hub", row.id, row.secret_nonce, row.secret_cipher);
    return normalizeImageGenHubConfig(JSON.parse(json) as unknown, { allowEmptyApiKey: true });
  }

  private fullRow(profileId: string): ProfileRow {
    const row = this.requireDb().prepare(
      "SELECT id, name, match_key, secret_nonce, secret_cipher, created_at FROM profile WHERE id = ?",
    ).get(profileId) as ProfileRow | undefined;
    if (!row) throw new Error("Profile not found.");
    return row;
  }

  private toPublic(row: ProfileRow): ImageGenHubPublicProfile {
    const { apiKey, ...config } = this.decryptConfig(row);
    return {
      id: row.id,
      name: row.name,
      config,
      apiKeyConfigured: apiKey !== "",
      createdAt: row.created_at,
    };
  }

  private uniqueName(desired: string, excludeId: string | null): string {
    const taken = new Set(
      (this.requireDb().prepare("SELECT id, name FROM profile").all() as Array<{ id: string; name: string }>)
        .filter((row) => row.id !== excludeId)
        .map((row) => row.name.trim().toLowerCase()),
    );
    if (!taken.has(desired.toLowerCase())) return desired;
    for (let index = 2; index < 1000; index += 1) {
      const candidate = `${desired} (${index})`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    throw new Error("Profile name is already used.");
  }

  private requireDb(): DbSync {
    if (!this.db) throw new Error(`image gen hub unavailable: ${this.unavailableReason}`);
    return this.db;
  }

  private requireKey(): Uint8Array {
    if (!this.key) throw new Error(`image gen hub unavailable: ${this.unavailableReason}`);
    return this.key;
  }
}

function loadOrCreateKey(path: string): Uint8Array {
  if (existsSync(path)) {
    const key = readFileSync(path);
    if (key.byteLength !== 32) throw new Error("image-gen-hub.key must be 32 bytes");
    return new Uint8Array(key);
  }
  const key = randomBytes(32);
  writeFileSync(path, key, { mode: 0o600 });
  return new Uint8Array(key);
}

function normalizeName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > LIMITS.name) throw new Error("Profile name is required.");
  return name;
}

function isDeviceId(value: string): boolean {
  return /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
}
