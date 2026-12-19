import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { decryptHubSecret, encryptHubSecret } from "./tokenHubCipher.js";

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

export type S3HubProvider = "amazon" | "tencent" | "azure" | "gcs" | "firebase" | "volcengine";
export type S3HubUrlMode = "presigned" | "public";

export type S3HubConfig = {
  provider: S3HubProvider;
  region: string;
  bucket: string;
  accessKeyId: string;
  endpoint?: string;
  keyPrefix?: string;
  urlMode: S3HubUrlMode;
  enabled: boolean;
  secretAccessKey: string;
};

export type S3HubPublicConfig = Omit<S3HubConfig, "secretAccessKey">;

export type S3HubPublicProfile = {
  id: string;
  name: string;
  config: S3HubPublicConfig;
  secretConfigured: boolean;
  createdAt: number;
};

export type S3HubSnapshot = {
  profiles: S3HubPublicProfile[];
  deviceProfileIds: Record<string, string[]>;
};

export type S3HubProfileInput = {
  name: string;
  config: S3HubConfig;
};

export type S3HubUpdatePatch = {
  name?: string;
  config?: S3HubConfig;
};

export type S3HubTransferProfile = {
  id: string;
  name: string;
  config: S3HubConfig;
};

type ProfileRow = {
  id: string;
  name: string;
  match_key: string;
  secret_nonce: string;
  secret_cipher: string;
  created_at: number;
};

const LIMITS = { name: 80, region: 120, bucket: 120, accessKeyId: 200, secret: 16_384, endpoint: 300, keyPrefix: 200 };

export function s3MatchKey(
  config: Pick<S3HubConfig, "provider" | "region" | "bucket" | "endpoint"> & { accessKeyId?: string },
): string {
  return [
    config.provider,
    config.provider === "azure"
      ? (config.accessKeyId ?? "").trim().toLowerCase()
      : config.provider === "gcs" || config.provider === "firebase"
        ? ""
        : config.region.trim().toLowerCase(),
    config.bucket.trim().toLowerCase(),
    (config.endpoint ?? "").trim().toLowerCase(),
  ].join("\0");
}

function requiredText(value: unknown, label: string, max: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new Error(`${label} is required.`);
  if (text.length > max) throw new Error(`${label} is too long.`);
  return text;
}

export function normalizeS3HubConfig(
  value: unknown,
  options: { requireSecret?: boolean } = {},
): S3HubConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Storage settings are required.");
  }
  const raw = value as Record<string, unknown>;
  const provider = raw.provider === undefined || raw.provider === "" ? "amazon" : raw.provider;
  if (
    provider !== "amazon" &&
    provider !== "tencent" &&
    provider !== "azure" &&
    provider !== "gcs" &&
    provider !== "firebase" &&
    provider !== "volcengine"
  ) {
    throw new Error("Unsupported storage provider.");
  }
  const isGoogle = provider === "gcs" || provider === "firebase";
  const needsRegion = provider === "amazon" || provider === "tencent" || provider === "volcengine";
  const secretAccessKey = typeof raw.secretAccessKey === "string" ? raw.secretAccessKey.trim() : "";
  if (options.requireSecret && !secretAccessKey) {
    throw new Error(
      provider === "azure"
        ? "Account key or SAS token is required."
        : isGoogle
          ? "HMAC secret or service account JSON is required."
          : "Secret access key is required.",
    );
  }
  if (secretAccessKey.length > LIMITS.secret) throw new Error("Secret access key is too long.");

  const rawRegion = typeof raw.region === "string" ? raw.region.trim() : "";
  if (rawRegion.length > LIMITS.region) throw new Error("Region is too long.");

  const rawBucket = typeof raw.bucket === "string" ? raw.bucket.trim() : "";
  const cleanedBucket = isGoogle ? rawBucket.replace(/^gs:\/\//i, "").replace(/\/+$/, "") : rawBucket;

  const config: S3HubConfig = {
    provider,
    region: needsRegion ? requiredText(raw.region, "Region", LIMITS.region) : rawRegion,
    bucket: requiredText(cleanedBucket, provider === "azure" ? "Container" : "Bucket", LIMITS.bucket),
    accessKeyId: requiredText(
      raw.accessKeyId,
      provider === "azure"
        ? "Storage account"
        : isGoogle
          ? "Access key or service account"
          : "Access key ID",
      LIMITS.accessKeyId,
    ),
    urlMode: raw.urlMode === "public" ? "public" : "presigned",
    enabled: raw.enabled !== false,
    secretAccessKey,
  };
  if (typeof raw.endpoint === "string" && raw.endpoint.trim()) {
    const endpoint = raw.endpoint.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    if (!endpoint || endpoint.length > LIMITS.endpoint) throw new Error("Endpoint is invalid.");
    config.endpoint = endpoint;
  }
  if (typeof raw.keyPrefix === "string" && raw.keyPrefix.trim()) {
    const prefix = raw.keyPrefix.trim().replace(/^\/+/, "");
    if (prefix.length > LIMITS.keyPrefix) throw new Error("Key prefix is too long.");
    config.keyPrefix = prefix.endsWith("/") ? prefix : `${prefix}/`;
  }
  return config;
}

export class S3HubStore {
  readonly dbPath: string;
  private readonly keyPath: string;
  private db: DbSync | null = null;
  private key: Uint8Array | null = null;
  private loadError: string | null = null;

  constructor(dataDir: string) {
    this.dbPath = join(dataDir, "s3-hub.db");
    this.keyPath = join(dataDir, "s3-hub.key");
    try {
      mkdirSync(dataDir, { recursive: true });
      const Ctor = loadDatabaseSync();
      if (!Ctor) {
        this.loadError = "node:sqlite unavailable (Node < 22.13?)";
        console.warn(`[jellybot-relay] s3 hub disabled: ${this.loadError}`);
        return;
      }
      this.key = loadOrCreateKey(this.keyPath);
      this.db = new Ctor(this.dbPath);
      this.db.exec(SCHEMA);
    } catch (err) {
      this.db = null;
      this.key = null;
      this.loadError = err instanceof Error ? err.message : String(err);
      console.warn(`[jellybot-relay] s3 hub disabled: ${this.loadError}`);
    }
  }

  get available(): boolean {
    return this.db !== null && this.key !== null;
  }

  get unavailableReason(): string | null {
    return this.available ? null : (this.loadError ?? "s3 hub store closed");
  }

  close(): void {
    this.db?.close();
    this.db = null;
    this.key = null;
  }

  snapshot(): S3HubSnapshot {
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

  addProfiles(inputs: S3HubProfileInput[]): S3HubSnapshot {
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
        const fields = normalizeInput(input);
        const id = randomUUID();
        const secret = encryptHubSecret(key, "s3-hub", id, JSON.stringify(fields.config));
        insert.run(id, this.uniqueName(fields.name, null), s3MatchKey(fields.config), secret.nonce, secret.cipherText, ts, ts);
        ts += 1;
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return this.snapshot();
  }

  updateProfile(profileId: string, patch: S3HubUpdatePatch): S3HubSnapshot {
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
      const incoming = normalizeS3HubConfig(patch.config);
      const config: S3HubConfig = {
        ...incoming,
        secretAccessKey: incoming.secretAccessKey || current.secretAccessKey,
      };
      const secret = encryptHubSecret(this.requireKey(), "s3-hub", profileId, JSON.stringify(config));
      matchKey = s3MatchKey(config);
      nonce = secret.nonce;
      cipher = secret.cipherText;
    }
    const result = db.prepare(
      "UPDATE profile SET name = ?, match_key = ?, secret_nonce = ?, secret_cipher = ?, updated_at = ? WHERE id = ?",
    ).run(nextName, matchKey, nonce, cipher, Date.now(), profileId);
    if (Number(result.changes) !== 1) throw new Error("Profile not found.");
    return this.snapshot();
  }

  removeProfile(profileId: string): S3HubSnapshot {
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

  getTransfer(profileId: string): S3HubTransferProfile {
    const row = this.fullRow(profileId);
    return { id: row.id, name: row.name, config: this.decryptConfig(row) };
  }

  findByMatch(
    config: Pick<S3HubConfig, "provider" | "region" | "bucket" | "endpoint"> & { accessKeyId?: string },
  ): S3HubPublicProfile | null {
    const key = s3MatchKey(config);
    const db = this.requireDb();
    const row = db.prepare(
      `SELECT id, name, match_key, secret_nonce, secret_cipher, created_at
       FROM profile WHERE match_key = ? ORDER BY created_at ASC, id ASC LIMIT 1`,
    ).get(key) as ProfileRow | undefined;
    return row ? this.toPublic(row) : null;
  }

  upsertByMatch(input: S3HubProfileInput): {
    snapshot: S3HubSnapshot;
    profileId: string;
    action: "added" | "overwritten";
  } {
    const fields = normalizeInput(input);
    const existing = this.findByMatch(fields.config);
    if (!existing) {
      const db = this.requireDb();
      const id = randomUUID();
      const now = Date.now();
      const secret = encryptHubSecret(this.requireKey(), "s3-hub", id, JSON.stringify(fields.config));
      db.prepare(
        `INSERT INTO profile (id, name, match_key, secret_nonce, secret_cipher, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        this.uniqueName(fields.name, null),
        s3MatchKey(fields.config),
        secret.nonce,
        secret.cipherText,
        now,
        now,
      );
      return { snapshot: this.snapshot(), profileId: id, action: "added" };
    }
    this.updateProfile(existing.id, { name: fields.name, config: fields.config });
    return { snapshot: this.snapshot(), profileId: existing.id, action: "overwritten" };
  }

  assignProfile(deviceId: string, profileId: string): S3HubSnapshot {
    const db = this.requireDb();
    if (!isDeviceId(deviceId)) throw new Error("Invalid device.");
    if (!db.prepare("SELECT id FROM profile WHERE id = ?").get(profileId)) throw new Error("Profile not found.");
    db.exec("BEGIN");
    try {
      // A device runs exactly one storage profile at a time, so a new link replaces the old one.
      db.prepare("DELETE FROM device_profile WHERE device_id = ?").run(deviceId);
      db.prepare("INSERT INTO device_profile (device_id, profile_id) VALUES (?, ?)").run(deviceId, profileId);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return this.snapshot();
  }

  unassignProfile(deviceId: string, profileId: string): S3HubSnapshot {
    this.requireDb().prepare("DELETE FROM device_profile WHERE device_id = ? AND profile_id = ?")
      .run(deviceId, profileId);
    return this.snapshot();
  }

  private decryptConfig(row: ProfileRow): S3HubConfig {
    const json = decryptHubSecret(this.requireKey(), "s3-hub", row.id, row.secret_nonce, row.secret_cipher);
    return normalizeS3HubConfig(JSON.parse(json) as unknown);
  }

  private fullRow(profileId: string): ProfileRow {
    const row = this.requireDb().prepare(
      "SELECT id, name, match_key, secret_nonce, secret_cipher, created_at FROM profile WHERE id = ?",
    ).get(profileId) as ProfileRow | undefined;
    if (!row) throw new Error("Profile not found.");
    return row;
  }

  private toPublic(row: ProfileRow): S3HubPublicProfile {
    const { secretAccessKey, ...config } = this.decryptConfig(row);
    return {
      id: row.id,
      name: row.name,
      config,
      secretConfigured: secretAccessKey !== "",
      createdAt: row.created_at,
    };
  }

  private uniqueName(desired: string, excludeId: string | null): string {
    const db = this.requireDb();
    const taken = new Set(
      (db.prepare("SELECT id, name FROM profile").all() as Array<{ id: string; name: string }>)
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
    if (!this.db) throw new Error(`s3 hub unavailable: ${this.unavailableReason}`);
    return this.db;
  }

  private requireKey(): Uint8Array {
    if (!this.key) throw new Error(`s3 hub unavailable: ${this.unavailableReason}`);
    return this.key;
  }
}

function loadOrCreateKey(path: string): Uint8Array {
  if (existsSync(path)) {
    const key = readFileSync(path);
    if (key.byteLength !== 32) throw new Error("s3-hub.key must be 32 bytes");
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

function normalizeInput(input: S3HubProfileInput): { name: string; config: S3HubConfig } {
  return {
    name: normalizeName(input.name),
    config: normalizeS3HubConfig(input.config, { requireSecret: true }),
  };
}

function isDeviceId(value: string): boolean {
  return /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
}
