import { normalizeProviderBaseUrl } from "./TokenHubController.js";

export type ImageGenApiProtocol = "auto" | "openai_images" | "gemini";
export type ImageGenImageInput = "base64" | "url";

export type ImageGenModelConfig = {
  baseUrl: string;
  modelId: string;
  apiProtocol?: ImageGenApiProtocol;
  rawEndpoint: boolean;
  watermark?: boolean;
  imageInput?: ImageGenImageInput;
};

export type ImageGenProfileDraft = ImageGenModelConfig & { apiKey?: string };

export type ImageGenHubProfile = {
  id: string;
  name: string;
  config: ImageGenModelConfig;
  apiKeyConfigured: boolean;
  createdAt: number;
};

export type ImageGenHubSnapshot = {
  status: "ready" | "loading" | "unavailable";
  statusDetail: string | null;
  profiles: ImageGenHubProfile[];
  selectedProfileId: string | null;
  deviceProfileIds: Record<string, string[]>;
};

export type ImageGenHubChange = "profiles" | "device";
export type SyncMatch = "add" | "overwrite";

export type ImageGenTarget = Pick<ImageGenModelConfig, "baseUrl" | "modelId">;

export type DeviceSyncImageGenProvider = {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  apiProtocol?: ImageGenApiProtocol;
  rawEndpoint: boolean;
  watermark?: boolean;
  imageInput?: ImageGenImageInput;
  active: boolean;
  apiKeyConfigured: boolean;
  match: SyncMatch;
};

export type DeviceSyncImageGenPending = "preview" | "push" | "pull" | "remove" | "activate" | null;

export type DeviceImageGenOperation = {
  status: "pending" | "done" | "failed";
  action?: SyncMatch;
  error?: string;
};

type DeviceMutation = "push" | "pull" | "remove" | "activate";

type ServerSnapshot = {
  profiles: ImageGenHubProfile[];
  deviceProfileIds: Record<string, string[]>;
};

export type DeviceSyncImageGenPreview = {
  deviceOnline: boolean;
  supportsSync: boolean;
  activeProviderId: string;
  hubProfiles: Array<ImageGenHubProfile & { match: SyncMatch }>;
  deviceProviders: DeviceSyncImageGenProvider[];
  snapshot: ServerSnapshot;
};

export type ImageGenHubDevice = { deviceId: string; name: string; online: boolean };

export type ImageGenHubControllerOptions = {
  apiBase: () => string;
  sessionToken: () => string;
  devices?: () => ImageGenHubDevice[];
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function emptySnapshot(status: ImageGenHubSnapshot["status"], detail: string | null): ImageGenHubSnapshot {
  return {
    status,
    statusDetail: detail,
    profiles: [],
    selectedProfileId: null,
    deviceProfileIds: {},
  };
}

export function imageGenTargetKey(config: ImageGenTarget): string {
  return `${normalizeProviderBaseUrl(config.baseUrl, false).toLowerCase()}\0${config.modelId.trim()}`;
}

function hasMatch(list: ImageGenTarget[], target: ImageGenTarget): boolean {
  const key = imageGenTargetKey(target);
  return list.some((item) => imageGenTargetKey(item) === key);
}

export class ImageGenHubController {
  private snapshot = emptySnapshot("loading", null);
  private listeners = new Set<(change: ImageGenHubChange) => void>();
  private syncPendingByDevice = new Map<string, DeviceSyncImageGenPending>();
  private syncErrorByDevice = new Map<string, string | null>();
  private previewByDevice = new Map<string, DeviceSyncImageGenPreview>();
  private previewRequests = new Map<string, Promise<DeviceSyncImageGenPreview>>();
  private operations = new Map<string, DeviceImageGenOperation>();
  private onlineByDevice = new Map<string, boolean>();
  private syncAnnouncements = new Map<string, string>();
  private sendDeviceId = "";

  constructor(private readonly options: ImageGenHubControllerOptions) {}

  getSnapshot(): ImageGenHubSnapshot {
    return clone(this.snapshot);
  }

  getDevices(): ImageGenHubDevice[] {
    return (this.options.devices?.() ?? []).map((device) => ({ ...device }));
  }

  getSyncPending(deviceId: string): DeviceSyncImageGenPending {
    return this.syncPendingByDevice.get(deviceId) ?? null;
  }

  getSyncError(deviceId: string): string | null {
    return this.syncErrorByDevice.get(deviceId) ?? null;
  }

  setDeviceOnline(deviceId: string, online: boolean): void {
    const prevOnline = this.onlineByDevice.get(deviceId);
    this.onlineByDevice.set(deviceId, online);
    const cached = this.previewByDevice.get(deviceId);
    if (cached && cached.deviceOnline !== online) {
      cached.deviceOnline = online;
      this.notify("device");
      return;
    }
    if (prevOnline !== online) {
      this.notify("device");
    }
  }

  getDeviceSyncPreview(deviceId: string): DeviceSyncImageGenPreview | null {
    const cached = this.previewByDevice.get(deviceId);
    if (!cached) return null;
    const preview = clone(cached);
    if (this.onlineByDevice.get(deviceId) === false) preview.deviceOnline = false;
    const hubConfigs = this.snapshot.profiles.map((profile) => profile.config);
    preview.deviceProviders = preview.deviceProviders.map((provider) => ({
      ...provider,
      match: hasMatch(hubConfigs, provider) ? "overwrite" : "add",
    }));
    preview.hubProfiles = this.snapshot.profiles.map((profile) => ({
      ...profile,
      match: hasMatch(preview.deviceProviders, profile.config) ? "overwrite" : "add",
    }));
    return preview;
  }

  getDeviceOperation(deviceId: string, kind: DeviceMutation, targetId: string): DeviceImageGenOperation | null {
    const operation = this.operations.get(this.operationKey(deviceId, kind, targetId));
    return operation ? { ...operation } : null;
  }

  getSyncAnnouncement(deviceId: string): string {
    return this.syncAnnouncements.get(deviceId) ?? "";
  }

  getSendDevice(): string {
    return this.sendDeviceId;
  }

  setSendDevice(deviceId: string): void {
    this.sendDeviceId = deviceId;
  }

  subscribe(listener: (change: ImageGenHubChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  selectProfile(profileId: string): void {
    if (!this.snapshot.profiles.some((item) => item.id === profileId)) return;
    if (this.snapshot.selectedProfileId === profileId) return;
    this.snapshot.selectedProfileId = profileId;
    this.notify("profiles");
  }

  async refresh(): Promise<void> {
    if (!this.options.sessionToken()) {
      this.snapshot = emptySnapshot("unavailable", "Sign in required.");
      this.notify("profiles");
      return;
    }
    try {
      this.apply(await this.request<ServerSnapshot>(""));
    } catch (err) {
      this.snapshot = emptySnapshot("unavailable", err instanceof Error ? err.message : String(err));
      this.notify("profiles");
    }
  }

  async addProfile(input: { name: string; config: ImageGenProfileDraft }): Promise<void> {
    const created = await this.request<ServerSnapshot>("/profiles", {
      method: "POST",
      body: JSON.stringify({ profiles: [input] }),
    });
    const newest = created.profiles[created.profiles.length - 1]?.id;
    this.apply(created, newest);
  }

  async updateProfile(profileId: string, patch: { name?: string; config?: ImageGenProfileDraft }): Promise<void> {
    this.apply(await this.request<ServerSnapshot>(`/profiles/${encodeURIComponent(profileId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }));
  }

  async removeProfile(profileId: string): Promise<void> {
    this.apply(await this.request<ServerSnapshot>(`/profiles/${encodeURIComponent(profileId)}`, {
      method: "DELETE",
    }));
  }

  loadDeviceSyncPreview(deviceId: string): Promise<DeviceSyncImageGenPreview> {
    const inFlight = this.previewRequests.get(deviceId);
    if (inFlight) return inFlight;
    if (this.getSyncPending(deviceId)) return Promise.reject(new Error("An image model operation is still running."));
    this.clearDeviceOperations(deviceId);
    const request = this.fetchDevicePreview(deviceId)
      .then(() => {
        this.setSyncState(deviceId, null, null);
        return this.getDeviceSyncPreview(deviceId)!;
      })
      .catch((err: unknown) => {
        this.setSyncState(deviceId, null, formatSyncError(err));
        throw err;
      })
      .finally(() => this.previewRequests.delete(deviceId));
    this.previewRequests.set(deviceId, request);
    this.setSyncState(deviceId, "preview", null);
    return request;
  }

  async pushProfileToDevice(
    deviceId: string,
    profileId: string,
    opts?: { setActive?: boolean },
  ): Promise<{ action: SyncMatch }> {
    return this.mutateDevice(deviceId, "push", profileId, async () => {
      const result = await this.request<{
        action: string;
        deviceProviderId: string | null;
        activeProviderId: string;
        snapshot: ServerSnapshot;
      }>(
        `/devices/${encodeURIComponent(deviceId)}/push`,
        {
          method: "POST",
          body: JSON.stringify({ profileId, ...(opts?.setActive ? { setActive: true } : {}) }),
        },
      );
      this.apply(result.snapshot);
      if (result.deviceProviderId) {
        this.operations.delete(this.operationKey(deviceId, "pull", result.deviceProviderId));
      }
      return { action: result.action === "overwritten" ? "overwrite" : "add" };
    });
  }

  async pullProviderFromDevice(deviceId: string, providerId: string): Promise<{ action: SyncMatch }> {
    return this.mutateDevice(deviceId, "pull", providerId, async () => {
      const result = await this.request<{ action: string; profileId: string; snapshot: ServerSnapshot }>(
        `/devices/${encodeURIComponent(deviceId)}/pull`,
        { method: "POST", body: JSON.stringify({ providerId }) },
      );
      this.apply(result.snapshot, result.profileId);
      return { action: result.action === "overwritten" ? "overwrite" : "add" };
    });
  }

  async setActiveProviderOnDevice(deviceId: string, deviceProviderId: string): Promise<void> {
    await this.mutateDevice(deviceId, "activate", deviceProviderId, async () => {
      const result = await this.request<{ activeProviderId: string; snapshot: ServerSnapshot }>(
        `/devices/${encodeURIComponent(deviceId)}/set-active`,
        { method: "POST", body: JSON.stringify({ deviceProviderId }) },
      );
      this.apply(result.snapshot, undefined, "device");
      return {};
    });
  }

  async removeProviderFromDevice(deviceId: string, deviceProviderId: string): Promise<void> {
    await this.mutateDevice(deviceId, "remove", deviceProviderId, async () => {
      const cached = this.previewByDevice.get(deviceId);
      const removed = cached?.deviceProviders.find((item) => item.id === deviceProviderId);
      const result = await this.request<{ removed: boolean; snapshot: ServerSnapshot }>(
        `/devices/${encodeURIComponent(deviceId)}/remove`,
        { method: "POST", body: JSON.stringify({ deviceProviderId }) },
      );
      this.apply(result.snapshot);
      if (removed) {
        for (const profile of this.snapshot.profiles) {
          if (hasMatch([removed], profile.config)) {
            this.operations.delete(this.operationKey(deviceId, "push", profile.id));
          }
        }
      }
      this.operations.delete(this.operationKey(deviceId, "pull", deviceProviderId));
      return {};
    });
  }

  private async fetchDevicePreview(deviceId: string): Promise<void> {
    const preview = await this.request<DeviceSyncImageGenPreview>(`/devices/${encodeURIComponent(deviceId)}/sync-preview`);
    const previous = this.previewByDevice.get(deviceId);
    if (preview.deviceOnline || !previous) this.previewByDevice.set(deviceId, preview);
    else previous.deviceOnline = false;
    if (preview.snapshot) this.apply(preview.snapshot, undefined, "device");
  }

  private async mutateDevice<T extends { action?: SyncMatch }>(
    deviceId: string, kind: DeviceMutation, targetId: string, work: () => Promise<T>,
  ): Promise<T> {
    if (this.getSyncPending(deviceId)) throw new Error("An image model operation is still running.");
    const key = this.operationKey(deviceId, kind, targetId);
    const name = kind === "push"
      ? this.snapshot.profiles.find((profile) => profile.id === targetId)?.name ?? "Image model"
      : this.previewByDevice.get(deviceId)?.deviceProviders.find((item) => item.id === targetId)?.name ?? "image model";
    const verb = kind === "push" ? "Sending" : kind === "pull" ? "Copying" : kind === "activate" ? "Activating" : "Deleting";
    this.syncAnnouncements.set(deviceId, `${verb} ${name}…`);
    this.operations.set(key, { status: "pending" });
    this.setSyncState(deviceId, kind, null);
    let result: T;
    try {
      result = await work();
    } catch (err) {
      const message = formatSyncError(err);
      this.operations.set(key, { status: "failed", error: message });
      this.syncAnnouncements.set(deviceId, `${name}: ${message}`);
      this.setSyncState(deviceId, null, message);
      throw new Error(message);
    }
    let reloadError: string | null = null;
    try { await this.fetchDevicePreview(deviceId); }
    catch (err) { reloadError = `Change saved. Could not reload device image models: ${formatSyncError(err)}`; }
    if (kind === "activate") this.operations.delete(key);
    else this.operations.set(key, { status: "done", action: result.action });
    const doneText = kind === "push"
      ? (result.action === "overwrite" ? `Updated ${name}.` : `Sent ${name}.`)
      : kind === "pull"
        ? `Copied to Relay: ${name}.`
        : kind === "activate"
          ? `Set ${name} active.`
          : `Deleted ${name}.`;
    this.syncAnnouncements.set(deviceId, doneText);
    this.setSyncState(deviceId, null, reloadError);
    return result;
  }

  private operationKey(deviceId: string, kind: DeviceMutation, targetId: string): string {
    return JSON.stringify([deviceId, kind, targetId]);
  }

  private clearDeviceOperations(deviceId: string): void {
    for (const key of this.operations.keys()) {
      if ((JSON.parse(key) as string[])[0] === deviceId) this.operations.delete(key);
    }
  }

  private setSyncState(deviceId: string, pending: DeviceSyncImageGenPending, error: string | null): void {
    this.syncPendingByDevice.set(deviceId, pending);
    this.syncErrorByDevice.set(deviceId, error);
    this.notify("device");
  }

  private apply(server: ServerSnapshot, selectId?: string, change: ImageGenHubChange = "profiles"): void {
    const selected = selectId ?? this.snapshot.selectedProfileId;
    this.snapshot = {
      status: "ready",
      statusDetail: null,
      profiles: server.profiles,
      deviceProfileIds: server.deviceProfileIds ?? {},
      selectedProfileId: server.profiles.some((item) => item.id === selected)
        ? selected
        : server.profiles[0]?.id ?? null,
    };
    this.notify(change);
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const token = this.options.sessionToken();
    if (!token) throw new Error("Sign in required.");
    const res = await fetch(`${this.options.apiBase()}api/console/image-gen-hub${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        "x-auth-token": token,
      },
    });
    const data = await res.json().catch(() => ({})) as {
      error?: string;
      detail?: string;
    };
    if (!res.ok) {
      if (data.error === "device_update_required") {
        throw new Error(typeof data.detail === "string"
          ? data.detail
          : "Update this device to sync image generation models remotely.");
      }
      const error = typeof data.error === "string" ? data.error : `Request failed (${res.status})`;
      throw new Error(typeof data.detail === "string" ? data.detail : error);
    }
    return data as T;
  }

  private notify(change: ImageGenHubChange = "profiles"): void {
    for (const listener of this.listeners) listener(change);
  }
}

function formatSyncError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
