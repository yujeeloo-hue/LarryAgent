import type { IncomingMessage, ServerResponse } from "node:http";
import { verifySessionToken } from "./auth.js";
import type { DeviceAction } from "./protocol.js";
import {
  normalizeS3HubConfig,
  s3MatchKey,
  S3HubStore,
  type S3HubConfig,
  type S3HubPublicProfile,
  type S3HubSnapshot,
} from "./s3HubStore.js";

const MAX_BODY_BYTES = 256 * 1024;

export type DeviceSyncS3Storage = {
  provider: "amazon" | "tencent" | "azure" | "gcs" | "firebase" | "volcengine";
  region: string;
  bucket: string;
  accessKeyId: string;
  endpoint?: string;
  keyPrefix?: string;
  urlMode: "presigned" | "public";
  enabled: boolean;
  secretConfigured: boolean;
};

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>);
      } catch {
        resolve({});
      }
    });
    req.on("error", reject);
  });
}

function isUnsupportedSyncError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /unknown action/i.test(message);
}

function isNotConfiguredError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /not configured/i.test(message);
}

async function listDeviceStorage(
  callDevice: NonNullable<S3HubEndpointDeps["callDevice"]>,
  deviceId: string,
): Promise<DeviceSyncS3Storage | null> {
  const result = await callDevice(deviceId, "listSyncObjectStorage", {}) as {
    objectStorage?: DeviceSyncS3Storage | null;
  };
  const storage = result?.objectStorage;
  if (!storage || typeof storage.bucket !== "string" || !storage.bucket.trim()) return null;
  return storage;
}

function matchOf(
  source: Pick<S3HubConfig, "provider" | "region" | "bucket" | "endpoint"> & { accessKeyId?: string },
  target: (Pick<S3HubConfig, "provider" | "region" | "bucket" | "endpoint"> & { accessKeyId?: string }) | null,
): "add" | "overwrite" {
  return target && s3MatchKey(source) === s3MatchKey(target) ? "overwrite" : "add";
}

type S3HubEndpointDeps = {
  s3Hub: S3HubStore;
  isDeviceOnline?: (deviceId: string) => boolean;
  callDevice?: (deviceId: string, action: DeviceAction, payload?: unknown) => Promise<unknown>;
  onAudit?: (actor: string, action: string, detail?: string) => void;
};

export function createS3HubEndpoints(deps: S3HubEndpointDeps): {
  handle(pathname: string, req: IncomingMessage, res: ServerResponse): Promise<boolean>;
} {
  const prefix = "/api/console/s3-hub";
  const sendSnapshot = (res: ServerResponse, snapshot: S3HubSnapshot) => json(res, 200, snapshot);
  const hubProfilesWithMatch = (
    profiles: S3HubPublicProfile[],
    deviceStorage: DeviceSyncS3Storage | null,
  ) => profiles.map((profile) => ({ ...profile, match: matchOf(profile.config, deviceStorage) }));

  return {
    async handle(pathname, req, res) {
      if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return false;
      const session = verifySessionToken(req.headers["x-auth-token"]);
      if (!session) {
        json(res, 401, { error: "invalid_session" });
        return true;
      }
      if (!deps.s3Hub.available) {
        json(res, 503, { error: "s3_hub_unavailable", reason: deps.s3Hub.unavailableReason });
        return true;
      }
      try {
        if (req.method === "GET" && pathname === prefix) {
          sendSnapshot(res, deps.s3Hub.snapshot());
          return true;
        }
        if (req.method === "POST" && pathname === `${prefix}/profiles`) {
          const body = await readJsonBody(req);
          if (!Array.isArray(body.profiles)) {
            json(res, 400, { error: "invalid_profiles" });
            return true;
          }
          const snapshot = deps.s3Hub.addProfiles(body.profiles.map((item) => {
            if (!item || typeof item !== "object") throw new Error("invalid profile payload");
            const row = item as Record<string, unknown>;
            return {
              name: typeof row.name === "string" ? row.name : "",
              config: normalizeS3HubConfig(row.config, { requireSecret: true }),
            };
          }));
          deps.onAudit?.(session.username, "s3HubAdd", `added ${body.profiles.length} profiles`);
          sendSnapshot(res, snapshot);
          return true;
        }

        const profileMatch = /^\/api\/console\/s3-hub\/profiles\/([^/]+)$/.exec(pathname);
        if (profileMatch) {
          const profileId = decodeURIComponent(profileMatch[1]!);
          if (req.method === "PATCH") {
            const body = await readJsonBody(req);
            const patch: { name?: string; config?: S3HubConfig } = {};
            if (typeof body.name === "string") patch.name = body.name;
            if (body.config !== undefined) patch.config = normalizeS3HubConfig(body.config);
            if (patch.name === undefined && patch.config === undefined) {
              json(res, 400, { error: "invalid_patch" });
              return true;
            }
            const snapshot = deps.s3Hub.updateProfile(profileId, patch);
            deps.onAudit?.(session.username, "s3HubUpdate", deps.s3Hub.getTransfer(profileId).name.slice(0, 40));
            sendSnapshot(res, snapshot);
            return true;
          }
          if (req.method === "DELETE") {
            const transfer = deps.s3Hub.getTransfer(profileId);
            sendSnapshot(res, deps.s3Hub.removeProfile(profileId));
            deps.onAudit?.(session.username, "s3HubDelete", transfer.name.slice(0, 40));
            return true;
          }
        }

        const syncPreviewMatch = /^\/api\/console\/s3-hub\/devices\/([^/]+)\/sync-preview$/.exec(pathname);
        if (syncPreviewMatch && req.method === "GET") {
          const deviceId = decodeURIComponent(syncPreviewMatch[1]!);
          const online = deps.isDeviceOnline?.(deviceId) === true;
          const snapshot = deps.s3Hub.snapshot();
          if (!online || !deps.callDevice) {
            json(res, 200, {
              deviceOnline: online,
              supportsSync: false,
              hubProfiles: hubProfilesWithMatch(snapshot.profiles, null),
              deviceStorage: null as DeviceSyncS3Storage | null,
              snapshot,
            });
            return true;
          }
          try {
            const deviceStorage = await listDeviceStorage(deps.callDevice, deviceId);
            const hubProfile = deviceStorage
              ? snapshot.profiles.find((profile) => s3MatchKey(profile.config) === s3MatchKey(deviceStorage)) ?? null
              : null;
            json(res, 200, {
              deviceOnline: true,
              supportsSync: true,
              hubProfiles: hubProfilesWithMatch(snapshot.profiles, deviceStorage),
              deviceStorage: deviceStorage
                ? { ...deviceStorage, match: matchOf(deviceStorage, hubProfile?.config ?? null) }
                : null,
              snapshot,
            });
          } catch (err) {
            if (isUnsupportedSyncError(err)) {
              json(res, 200, {
                deviceOnline: true,
                supportsSync: false,
                hubProfiles: hubProfilesWithMatch(snapshot.profiles, null),
                deviceStorage: null,
                snapshot,
              });
              return true;
            }
            throw err;
          }
          return true;
        }

        const syncPushMatch = /^\/api\/console\/s3-hub\/devices\/([^/]+)\/push$/.exec(pathname);
        if (syncPushMatch && req.method === "POST") {
          const deviceId = decodeURIComponent(syncPushMatch[1]!);
          if (!deps.callDevice || deps.isDeviceOnline?.(deviceId) !== true) {
            json(res, 409, { error: "device offline" });
            return true;
          }
          const body = await readJsonBody(req);
          const profileId = typeof body.profileId === "string" ? body.profileId.trim() : "";
          if (!profileId) {
            json(res, 400, { error: "profileId required" });
            return true;
          }
          const transfer = deps.s3Hub.getTransfer(profileId);
          const result = await deps.callDevice(deviceId, "upsertSyncObjectStorage", transfer.config) as {
            action?: string;
          };
          const snapshot = deps.s3Hub.assignProfile(deviceId, profileId);
          deps.onAudit?.(
            session.username,
            "s3HubPush",
            `${deviceId} · ${transfer.name.slice(0, 40)} · ${result?.action ?? "ok"}`,
          );
          json(res, 200, {
            action: result?.action === "overwritten" ? "overwritten" : "added",
            profileId,
            snapshot,
          });
          return true;
        }

        const syncPullMatch = /^\/api\/console\/s3-hub\/devices\/([^/]+)\/pull$/.exec(pathname);
        if (syncPullMatch && req.method === "POST") {
          const deviceId = decodeURIComponent(syncPullMatch[1]!);
          if (!deps.callDevice || deps.isDeviceOnline?.(deviceId) !== true) {
            json(res, 409, { error: "device offline" });
            return true;
          }
          const body = await readJsonBody(req);
          const exported = await deps.callDevice(deviceId, "exportSyncObjectStorage", {}) as unknown;
          const config = normalizeS3HubConfig(exported);
          const requestedName = typeof body.name === "string" ? body.name.trim() : "";
          const upserted = deps.s3Hub.upsertByMatch({ name: requestedName || config.bucket, config });
          const snapshot = deps.s3Hub.assignProfile(deviceId, upserted.profileId);
          deps.onAudit?.(
            session.username,
            "s3HubPull",
            `${deviceId} · ${upserted.profileId.slice(0, 8)} · ${upserted.action}`,
          );
          json(res, 200, { action: upserted.action, profileId: upserted.profileId, snapshot });
          return true;
        }

        const syncRemoveMatch = /^\/api\/console\/s3-hub\/devices\/([^/]+)\/remove$/.exec(pathname);
        if (syncRemoveMatch && req.method === "POST") {
          const deviceId = decodeURIComponent(syncRemoveMatch[1]!);
          if (!deps.callDevice || deps.isDeviceOnline?.(deviceId) !== true) {
            json(res, 409, { error: "device offline" });
            return true;
          }
          const before = await listDeviceStorage(deps.callDevice, deviceId);
          if (!before) {
            json(res, 200, { removed: false, snapshot: deps.s3Hub.snapshot() });
            return true;
          }
          const removed = await deps.callDevice(deviceId, "removeSyncObjectStorage", {}) as { removed?: boolean };
          let snapshot = deps.s3Hub.snapshot();
          if (removed?.removed === true) {
            for (const profile of snapshot.profiles) {
              if (s3MatchKey(profile.config) === s3MatchKey(before)) {
                snapshot = deps.s3Hub.unassignProfile(deviceId, profile.id);
              }
            }
          }
          deps.onAudit?.(
            session.username,
            "s3HubRemoveFromDevice",
            `${deviceId} · ${before.bucket.slice(0, 40)} · ${removed?.removed ? "removed" : "missing"}`,
          );
          json(res, 200, { removed: removed?.removed === true, snapshot });
          return true;
        }

        json(res, 404, { error: "not_found" });
      } catch (err) {
        const message = err instanceof Error ? err.message : "s3 hub request failed";
        if (isUnsupportedSyncError(err)) {
          json(res, 409, {
            error: "device_update_required",
            detail: "Update this device to sync storage settings remotely.",
          });
          return true;
        }
        if (isNotConfiguredError(err)) {
          json(res, 409, { error: "device_storage_not_configured", detail: message });
          return true;
        }
        const status = /not found/i.test(message)
          ? 404
          : /unavailable|offline|timeout/i.test(message)
            ? 409
            : 400;
        json(res, status, { error: message });
      }
      return true;
    },
  };
}

export type { S3HubPublicProfile, S3HubSnapshot };
