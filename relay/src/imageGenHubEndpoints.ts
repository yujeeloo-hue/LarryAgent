import type { IncomingMessage, ServerResponse } from "node:http";
import { verifySessionToken } from "./auth.js";
import type { DeviceAction } from "./protocol.js";
import {
  imageGenMatchKey,
  ImageGenHubStore,
  normalizeImageGenHubConfig,
  type ImageGenHubApiProtocol,
  type ImageGenHubConfig,
  type ImageGenHubImageInput,
  type ImageGenHubPublicProfile,
  type ImageGenHubSnapshot,
} from "./imageGenHubStore.js";

const MAX_BODY_BYTES = 256 * 1024;

export type DeviceSyncImageGenProvider = {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  apiProtocol?: ImageGenHubApiProtocol;
  rawEndpoint: boolean;
  watermark?: boolean;
  imageInput?: ImageGenHubImageInput;
  active: boolean;
  apiKeyConfigured: boolean;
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

function matchAction(
  source: Pick<ImageGenHubConfig, "baseUrl" | "modelId">,
  targets: Array<Pick<ImageGenHubConfig, "baseUrl" | "modelId">>,
): "add" | "overwrite" {
  const key = imageGenMatchKey(source);
  return targets.some((target) => imageGenMatchKey(target) === key) ? "overwrite" : "add";
}

async function listDeviceProviders(
  callDevice: NonNullable<ImageGenHubEndpointDeps["callDevice"]>,
  deviceId: string,
): Promise<{ providers: DeviceSyncImageGenProvider[]; activeProviderId: string }> {
  const result = await callDevice(deviceId, "listSyncImageGenProviders", {}) as {
    providers?: DeviceSyncImageGenProvider[];
    activeProviderId?: string;
  };
  const providers = Array.isArray(result?.providers) ? result.providers : [];
  const activeProviderId = typeof result?.activeProviderId === "string"
    ? result.activeProviderId
    : (providers.find((provider) => provider.active)?.id ?? providers[0]?.id ?? "");
  return { providers, activeProviderId };
}

type ImageGenHubEndpointDeps = {
  imageGenHub: ImageGenHubStore;
  isDeviceOnline?: (deviceId: string) => boolean;
  callDevice?: (deviceId: string, action: DeviceAction, payload?: unknown) => Promise<unknown>;
  onAudit?: (actor: string, action: string, detail?: string) => void;
};

export function createImageGenHubEndpoints(deps: ImageGenHubEndpointDeps): {
  handle(pathname: string, req: IncomingMessage, res: ServerResponse): Promise<boolean>;
} {
  const prefix = "/api/console/image-gen-hub";
  const sendSnapshot = (res: ServerResponse, snapshot: ImageGenHubSnapshot) => json(res, 200, snapshot);

  return {
    async handle(pathname, req, res) {
      if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return false;
      const session = verifySessionToken(req.headers["x-auth-token"]);
      if (!session) {
        json(res, 401, { error: "invalid_session" });
        return true;
      }
      if (!deps.imageGenHub.available) {
        json(res, 503, { error: "image_gen_hub_unavailable", reason: deps.imageGenHub.unavailableReason });
        return true;
      }
      try {
        if (req.method === "GET" && pathname === prefix) {
          sendSnapshot(res, deps.imageGenHub.snapshot());
          return true;
        }
        if (req.method === "POST" && pathname === `${prefix}/profiles`) {
          const body = await readJsonBody(req);
          if (!Array.isArray(body.profiles)) {
            json(res, 400, { error: "invalid_profiles" });
            return true;
          }
          const snapshot = deps.imageGenHub.addProfiles(body.profiles.map((item) => {
            if (!item || typeof item !== "object") throw new Error("invalid profile payload");
            const row = item as Record<string, unknown>;
            return {
              name: typeof row.name === "string" ? row.name : "",
              config: normalizeImageGenHubConfig(row.config),
            };
          }));
          deps.onAudit?.(session.username, "imageGenHubAdd", `added ${body.profiles.length} profiles`);
          sendSnapshot(res, snapshot);
          return true;
        }

        const profileMatch = /^\/api\/console\/image-gen-hub\/profiles\/([^/]+)$/.exec(pathname);
        if (profileMatch) {
          const profileId = decodeURIComponent(profileMatch[1]!);
          if (req.method === "PATCH") {
            const body = await readJsonBody(req);
            const patch: { name?: string; config?: ImageGenHubConfig } = {};
            if (typeof body.name === "string") patch.name = body.name;
            if (body.config !== undefined) {
              patch.config = normalizeImageGenHubConfig(body.config, { allowEmptyApiKey: true });
            }
            if (patch.name === undefined && patch.config === undefined) {
              json(res, 400, { error: "invalid_patch" });
              return true;
            }
            const snapshot = deps.imageGenHub.updateProfile(profileId, patch);
            deps.onAudit?.(session.username, "imageGenHubUpdate", deps.imageGenHub.getTransfer(profileId).name.slice(0, 40));
            sendSnapshot(res, snapshot);
            return true;
          }
          if (req.method === "DELETE") {
            const transfer = deps.imageGenHub.getTransfer(profileId);
            sendSnapshot(res, deps.imageGenHub.removeProfile(profileId));
            deps.onAudit?.(session.username, "imageGenHubDelete", transfer.name.slice(0, 40));
            return true;
          }
        }

        const syncPreviewMatch = /^\/api\/console\/image-gen-hub\/devices\/([^/]+)\/sync-preview$/.exec(pathname);
        if (syncPreviewMatch && req.method === "GET") {
          const deviceId = decodeURIComponent(syncPreviewMatch[1]!);
          const online = deps.isDeviceOnline?.(deviceId) === true;
          const snapshot = deps.imageGenHub.snapshot();
          if (!online || !deps.callDevice) {
            json(res, 200, {
              deviceOnline: online,
              supportsSync: false,
              activeProviderId: "",
              hubProfiles: snapshot.profiles.map((profile) => ({ ...profile, match: "add" as const })),
              deviceProviders: [] as Array<DeviceSyncImageGenProvider & { match: "add" | "overwrite" }>,
              snapshot,
            });
            return true;
          }
          try {
            const { providers: deviceProviders, activeProviderId } = await listDeviceProviders(deps.callDevice, deviceId);
            const hubConfigs = snapshot.profiles.map((profile) => profile.config);
            json(res, 200, {
              deviceOnline: true,
              supportsSync: true,
              activeProviderId,
              hubProfiles: snapshot.profiles.map((profile) => ({
                ...profile,
                match: matchAction(profile.config, deviceProviders),
              })),
              deviceProviders: deviceProviders.map((provider) => ({
                ...provider,
                match: matchAction(provider, hubConfigs),
              })),
              snapshot,
            });
          } catch (err) {
            if (isUnsupportedSyncError(err)) {
              json(res, 200, {
                deviceOnline: true,
                supportsSync: false,
                activeProviderId: "",
                hubProfiles: snapshot.profiles.map((profile) => ({ ...profile, match: "add" as const })),
                deviceProviders: [],
                snapshot,
              });
              return true;
            }
            throw err;
          }
          return true;
        }

        const syncPushMatch = /^\/api\/console\/image-gen-hub\/devices\/([^/]+)\/push$/.exec(pathname);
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
          const transfer = deps.imageGenHub.getTransfer(profileId);
          const result = await deps.callDevice(deviceId, "upsertSyncImageGenProvider", {
            name: transfer.name,
            baseUrl: transfer.config.baseUrl,
            modelId: transfer.config.modelId,
            apiKey: transfer.config.apiKey,
            ...(transfer.config.apiProtocol ? { apiProtocol: transfer.config.apiProtocol } : {}),
            rawEndpoint: transfer.config.rawEndpoint === true,
            ...(typeof transfer.config.watermark === "boolean" ? { watermark: transfer.config.watermark } : {}),
            ...(transfer.config.imageInput ? { imageInput: transfer.config.imageInput } : {}),
            ...(body.setActive === true ? { setActive: true } : {}),
          }) as { id?: string; action?: string; activeProviderId?: string };
          const snapshot = deps.imageGenHub.assignProfile(deviceId, profileId);
          deps.onAudit?.(
            session.username,
            "imageGenHubPush",
            `${deviceId} · ${transfer.name.slice(0, 40)} · ${result?.action ?? "ok"}`,
          );
          json(res, 200, {
            action: result?.action === "overwritten" ? "overwritten" : "added",
            deviceProviderId: typeof result?.id === "string" ? result.id : null,
            activeProviderId: typeof result?.activeProviderId === "string" ? result.activeProviderId : "",
            snapshot,
          });
          return true;
        }

        const syncPullMatch = /^\/api\/console\/image-gen-hub\/devices\/([^/]+)\/pull$/.exec(pathname);
        if (syncPullMatch && req.method === "POST") {
          const deviceId = decodeURIComponent(syncPullMatch[1]!);
          if (!deps.callDevice || deps.isDeviceOnline?.(deviceId) !== true) {
            json(res, 409, { error: "device offline" });
            return true;
          }
          const body = await readJsonBody(req);
          const providerId = typeof body.providerId === "string" ? body.providerId.trim() : "";
          if (!providerId) {
            json(res, 400, { error: "providerId required" });
            return true;
          }
          const exported = await deps.callDevice(deviceId, "exportSyncImageGenProvider", { providerId }) as Record<string, unknown>;
          const config = normalizeImageGenHubConfig(exported, { allowEmptyApiKey: true });
          const exportedName = typeof exported?.name === "string" ? exported.name.trim() : "";
          const fallbackName = config.modelId.split("/").pop()?.trim() || config.modelId;
          const upserted = deps.imageGenHub.upsertByMatch({
            name: exportedName || fallbackName,
            config,
          });
          const snapshot = deps.imageGenHub.assignProfile(deviceId, upserted.profileId);
          deps.onAudit?.(
            session.username,
            "imageGenHubPull",
            `${deviceId} · ${upserted.profileId.slice(0, 8)} · ${upserted.action}`,
          );
          json(res, 200, { action: upserted.action, profileId: upserted.profileId, snapshot });
          return true;
        }

        const syncActiveMatch = /^\/api\/console\/image-gen-hub\/devices\/([^/]+)\/set-active$/.exec(pathname);
        if (syncActiveMatch && req.method === "POST") {
          const deviceId = decodeURIComponent(syncActiveMatch[1]!);
          if (!deps.callDevice || deps.isDeviceOnline?.(deviceId) !== true) {
            json(res, 409, { error: "device offline" });
            return true;
          }
          const body = await readJsonBody(req);
          const deviceProviderId = typeof body.deviceProviderId === "string" ? body.deviceProviderId.trim() : "";
          if (!deviceProviderId) {
            json(res, 400, { error: "deviceProviderId required" });
            return true;
          }
          const result = await deps.callDevice(deviceId, "setActiveSyncImageGenProvider", {
            providerId: deviceProviderId,
          }) as { activeProviderId?: string };
          deps.onAudit?.(
            session.username,
            "imageGenHubSetActive",
            `${deviceId} · ${deviceProviderId.slice(0, 8)}`,
          );
          json(res, 200, {
            activeProviderId: typeof result?.activeProviderId === "string" ? result.activeProviderId : deviceProviderId,
            snapshot: deps.imageGenHub.snapshot(),
          });
          return true;
        }

        const syncRemoveMatch = /^\/api\/console\/image-gen-hub\/devices\/([^/]+)\/remove$/.exec(pathname);
        if (syncRemoveMatch && req.method === "POST") {
          const deviceId = decodeURIComponent(syncRemoveMatch[1]!);
          if (!deps.callDevice || deps.isDeviceOnline?.(deviceId) !== true) {
            json(res, 409, { error: "device offline" });
            return true;
          }
          const body = await readJsonBody(req);
          if (Object.prototype.hasOwnProperty.call(body, "deviceProviderId")) {
            const deviceProviderId = typeof body.deviceProviderId === "string" ? body.deviceProviderId.trim() : "";
            if (!deviceProviderId) {
              json(res, 400, { error: "deviceProviderId required" });
              return true;
            }
            const { providers: deviceProviders } = await listDeviceProviders(deps.callDevice, deviceId);
            const target = deviceProviders.find((provider) => provider.id === deviceProviderId);
            if (!target) {
              json(res, 200, { removed: false, deviceProviderId, snapshot: deps.imageGenHub.snapshot() });
              return true;
            }
            const targetKey = imageGenMatchKey(target);
            const removed = await deps.callDevice(deviceId, "removeSyncImageGenProvider", {
              providerId: deviceProviderId,
            }) as { removed?: boolean };
            let snapshot = deps.imageGenHub.snapshot();
            if (removed?.removed === true && !deviceProviders.some((provider) =>
              provider.id !== deviceProviderId && imageGenMatchKey(provider) === targetKey)) {
              for (const profile of snapshot.profiles) {
                if (imageGenMatchKey(profile.config) === targetKey) {
                  snapshot = deps.imageGenHub.unassignProfile(deviceId, profile.id);
                }
              }
            }
            deps.onAudit?.(
              session.username,
              "imageGenHubRemoveFromDevice",
              `${deviceId} · ${deviceProviderId.slice(0, 8)} · ${removed?.removed ? "removed" : "missing"}`,
            );
            json(res, 200, { removed: removed?.removed === true, deviceProviderId, snapshot });
            return true;
          }
          const profileId = typeof body.profileId === "string" ? body.profileId.trim() : "";
          if (!profileId) {
            json(res, 400, { error: "profileId required" });
            return true;
          }
          const transfer = deps.imageGenHub.getTransfer(profileId);
          const removed = await deps.callDevice(deviceId, "removeSyncImageGenProvider", {
            baseUrl: transfer.config.baseUrl,
            modelId: transfer.config.modelId,
          }) as { removed?: boolean };
          const snapshot = deps.imageGenHub.unassignProfile(deviceId, profileId);
          deps.onAudit?.(
            session.username,
            "imageGenHubRemoveFromDevice",
            `${deviceId} · ${profileId.slice(0, 8)} · ${removed?.removed ? "removed" : "missing"}`,
          );
          json(res, 200, { removed: removed?.removed === true, snapshot });
          return true;
        }

        json(res, 404, { error: "not_found" });
      } catch (err) {
        const message = err instanceof Error ? err.message : "image gen hub request failed";
        if (isUnsupportedSyncError(err)) {
          json(res, 409, {
            error: "device_update_required",
            detail: "Update this device to sync image generation models remotely.",
          });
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

export type { ImageGenHubPublicProfile, ImageGenHubSnapshot };
