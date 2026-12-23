import type { IncomingMessage, ServerResponse } from "node:http";
import { verifySessionToken } from "./auth.js";
import type { DeviceAction } from "./protocol.js";
import {
  decisionMatchKey,
  DecisionHubStore,
  normalizeDecisionHubConfig,
  type DecisionHubApiProtocol,
  type DecisionHubConfig,
  type DecisionHubPublicProfile,
  type DecisionHubSnapshot,
} from "./decisionHubStore.js";

const MAX_BODY_BYTES = 256 * 1024;

export type DeviceSyncDecisionModel = {
  name: string;
  baseUrl: string;
  modelId: string;
  apiProtocol?: DecisionHubApiProtocol;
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

function isNotConfiguredError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /not configured/i.test(message);
}

async function listDeviceModel(
  callDevice: NonNullable<DecisionHubEndpointDeps["callDevice"]>,
  deviceId: string,
): Promise<DeviceSyncDecisionModel | null> {
  const result = await callDevice(deviceId, "listSyncDecisionModel", {}) as {
    decisionModel?: DeviceSyncDecisionModel | null;
  };
  const model = result?.decisionModel;
  if (!model || typeof model.baseUrl !== "string" || !model.baseUrl.trim() || typeof model.modelId !== "string" || !model.modelId.trim()) {
    return null;
  }
  return model;
}

function matchOf(
  source: Pick<DecisionHubConfig, "baseUrl" | "modelId">,
  target: Pick<DecisionHubConfig, "baseUrl" | "modelId"> | null,
): "add" | "overwrite" {
  return target && decisionMatchKey(source) === decisionMatchKey(target) ? "overwrite" : "add";
}

type DecisionHubEndpointDeps = {
  decisionHub: DecisionHubStore;
  isDeviceOnline?: (deviceId: string) => boolean;
  callDevice?: (deviceId: string, action: DeviceAction, payload?: unknown) => Promise<unknown>;
  onAudit?: (actor: string, action: string, detail?: string) => void;
};

export function createDecisionHubEndpoints(deps: DecisionHubEndpointDeps): {
  handle(pathname: string, req: IncomingMessage, res: ServerResponse): Promise<boolean>;
} {
  const prefix = "/api/console/decision-hub";
  const sendSnapshot = (res: ServerResponse, snapshot: DecisionHubSnapshot) => json(res, 200, snapshot);
  const hubProfilesWithMatch = (
    profiles: DecisionHubPublicProfile[],
    deviceModel: DeviceSyncDecisionModel | null,
  ) => profiles.map((profile) => ({ ...profile, match: matchOf(profile.config, deviceModel) }));

  return {
    async handle(pathname, req, res) {
      if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return false;
      const session = verifySessionToken(req.headers["x-auth-token"]);
      if (!session) {
        json(res, 401, { error: "invalid_session" });
        return true;
      }
      if (!deps.decisionHub.available) {
        json(res, 503, { error: "decision_hub_unavailable", reason: deps.decisionHub.unavailableReason });
        return true;
      }
      try {
        if (req.method === "GET" && pathname === prefix) {
          sendSnapshot(res, deps.decisionHub.snapshot());
          return true;
        }
        if (req.method === "POST" && pathname === `${prefix}/profiles`) {
          const body = await readJsonBody(req);
          if (!Array.isArray(body.profiles)) {
            json(res, 400, { error: "invalid_profiles" });
            return true;
          }
          const snapshot = deps.decisionHub.addProfiles(body.profiles.map((item) => {
            if (!item || typeof item !== "object") throw new Error("invalid profile payload");
            const row = item as Record<string, unknown>;
            return {
              name: typeof row.name === "string" ? row.name : "",
              config: normalizeDecisionHubConfig(row.config),
            };
          }));
          deps.onAudit?.(session.username, "decisionHubAdd", `added ${body.profiles.length} profiles`);
          sendSnapshot(res, snapshot);
          return true;
        }

        const profileMatch = /^\/api\/console\/decision-hub\/profiles\/([^/]+)$/.exec(pathname);
        if (profileMatch) {
          const profileId = decodeURIComponent(profileMatch[1]!);
          if (req.method === "PATCH") {
            const body = await readJsonBody(req);
            const patch: { name?: string; config?: DecisionHubConfig } = {};
            if (typeof body.name === "string") patch.name = body.name;
            if (body.config !== undefined) {
              patch.config = normalizeDecisionHubConfig(body.config, { allowEmptyApiKey: true });
            }
            if (patch.name === undefined && patch.config === undefined) {
              json(res, 400, { error: "invalid_patch" });
              return true;
            }
            const snapshot = deps.decisionHub.updateProfile(profileId, patch);
            deps.onAudit?.(session.username, "decisionHubUpdate", deps.decisionHub.getTransfer(profileId).name.slice(0, 40));
            sendSnapshot(res, snapshot);
            return true;
          }
          if (req.method === "DELETE") {
            const transfer = deps.decisionHub.getTransfer(profileId);
            sendSnapshot(res, deps.decisionHub.removeProfile(profileId));
            deps.onAudit?.(session.username, "decisionHubDelete", transfer.name.slice(0, 40));
            return true;
          }
        }

        const syncPreviewMatch = /^\/api\/console\/decision-hub\/devices\/([^/]+)\/sync-preview$/.exec(pathname);
        if (syncPreviewMatch && req.method === "GET") {
          const deviceId = decodeURIComponent(syncPreviewMatch[1]!);
          const online = deps.isDeviceOnline?.(deviceId) === true;
          const snapshot = deps.decisionHub.snapshot();
          if (!online || !deps.callDevice) {
            json(res, 200, {
              deviceOnline: online,
              supportsSync: false,
              hubProfiles: hubProfilesWithMatch(snapshot.profiles, null),
              deviceModel: null as DeviceSyncDecisionModel | null,
              snapshot,
            });
            return true;
          }
          try {
            const deviceModel = await listDeviceModel(deps.callDevice, deviceId);
            const hubProfile = deviceModel
              ? snapshot.profiles.find((profile) => decisionMatchKey(profile.config) === decisionMatchKey(deviceModel)) ?? null
              : null;
            json(res, 200, {
              deviceOnline: true,
              supportsSync: true,
              hubProfiles: hubProfilesWithMatch(snapshot.profiles, deviceModel),
              deviceModel: deviceModel
                ? { ...deviceModel, match: matchOf(deviceModel, hubProfile?.config ?? null) }
                : null,
              snapshot,
            });
          } catch (err) {
            if (isUnsupportedSyncError(err)) {
              json(res, 200, {
                deviceOnline: true,
                supportsSync: false,
                hubProfiles: hubProfilesWithMatch(snapshot.profiles, null),
                deviceModel: null,
                snapshot,
              });
              return true;
            }
            throw err;
          }
          return true;
        }

        const syncPushMatch = /^\/api\/console\/decision-hub\/devices\/([^/]+)\/push$/.exec(pathname);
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
          const transfer = deps.decisionHub.getTransfer(profileId);
          const result = await deps.callDevice(deviceId, "upsertSyncDecisionModel", {
            name: transfer.name,
            baseUrl: transfer.config.baseUrl,
            modelId: transfer.config.modelId,
            ...(transfer.config.apiProtocol ? { apiProtocol: transfer.config.apiProtocol } : {}),
            apiKey: transfer.config.apiKey,
          }) as { action?: string };
          const snapshot = deps.decisionHub.assignProfile(deviceId, profileId);
          deps.onAudit?.(
            session.username,
            "decisionHubPush",
            `${deviceId} · ${transfer.name.slice(0, 40)} · ${result?.action ?? "ok"}`,
          );
          json(res, 200, {
            action: result?.action === "overwritten" ? "overwritten" : "added",
            profileId,
            snapshot,
          });
          return true;
        }

        const syncPullMatch = /^\/api\/console\/decision-hub\/devices\/([^/]+)\/pull$/.exec(pathname);
        if (syncPullMatch && req.method === "POST") {
          const deviceId = decodeURIComponent(syncPullMatch[1]!);
          if (!deps.callDevice || deps.isDeviceOnline?.(deviceId) !== true) {
            json(res, 409, { error: "device offline" });
            return true;
          }
          const body = await readJsonBody(req);
          const exported = await deps.callDevice(deviceId, "exportSyncDecisionModel", {}) as Record<string, unknown>;
          const config = normalizeDecisionHubConfig(exported, { allowEmptyApiKey: true });
          const requestedName = typeof body.name === "string" ? body.name.trim() : "";
          const exportedName = typeof exported?.name === "string" ? exported.name.trim() : "";
          const fallbackName = config.modelId.split("/").pop()?.trim() || config.modelId;
          const upserted = deps.decisionHub.upsertByMatch({
            name: requestedName || exportedName || fallbackName,
            config,
          });
          const snapshot = deps.decisionHub.assignProfile(deviceId, upserted.profileId);
          deps.onAudit?.(
            session.username,
            "decisionHubPull",
            `${deviceId} · ${upserted.profileId.slice(0, 8)} · ${upserted.action}`,
          );
          json(res, 200, { action: upserted.action, profileId: upserted.profileId, snapshot });
          return true;
        }

        const syncRemoveMatch = /^\/api\/console\/decision-hub\/devices\/([^/]+)\/remove$/.exec(pathname);
        if (syncRemoveMatch && req.method === "POST") {
          const deviceId = decodeURIComponent(syncRemoveMatch[1]!);
          if (!deps.callDevice || deps.isDeviceOnline?.(deviceId) !== true) {
            json(res, 409, { error: "device offline" });
            return true;
          }
          const before = await listDeviceModel(deps.callDevice, deviceId);
          if (!before) {
            json(res, 200, { removed: false, snapshot: deps.decisionHub.snapshot() });
            return true;
          }
          const removed = await deps.callDevice(deviceId, "removeSyncDecisionModel", {}) as { removed?: boolean };
          let snapshot = deps.decisionHub.snapshot();
          if (removed?.removed === true) {
            for (const profile of snapshot.profiles) {
              if (decisionMatchKey(profile.config) === decisionMatchKey(before)) {
                snapshot = deps.decisionHub.unassignProfile(deviceId, profile.id);
              }
            }
          }
          deps.onAudit?.(
            session.username,
            "decisionHubRemoveFromDevice",
            `${deviceId} · ${before.modelId.slice(0, 40)} · ${removed?.removed ? "removed" : "missing"}`,
          );
          json(res, 200, { removed: removed?.removed === true, snapshot });
          return true;
        }

        json(res, 404, { error: "not_found" });
      } catch (err) {
        const message = err instanceof Error ? err.message : "decision hub request failed";
        if (isUnsupportedSyncError(err)) {
          json(res, 409, {
            error: "device_update_required",
            detail: "Update this device to sync decision model settings remotely.",
          });
          return true;
        }
        if (isNotConfiguredError(err)) {
          json(res, 409, { error: "device_decision_model_not_configured", detail: message });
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

export type { DecisionHubPublicProfile, DecisionHubSnapshot };
