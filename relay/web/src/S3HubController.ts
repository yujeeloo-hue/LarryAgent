export type S3ProviderKind = "amazon" | "tencent" | "azure" | "gcs" | "firebase" | "volcengine";
export type S3UrlMode = "presigned" | "public";

export type S3StorageConfig = {
  provider: S3ProviderKind;
  region: string;
  bucket: string;
  accessKeyId: string;
  endpoint?: string;
  keyPrefix?: string;
  urlMode: S3UrlMode;
  enabled: boolean;
};

export type S3ProfileDraft = S3StorageConfig & { secretAccessKey?: string };

export type S3HubProfile = {
  id: string;
  name: string;
  config: S3StorageConfig;
  secretConfigured: boolean;
  createdAt: number;
};

export type S3HubSnapshot = {
  status: "ready" | "loading" | "unavailable";
  statusDetail: string | null;
  profiles: S3HubProfile[];
  selectedProfileId: string | null;
  deviceProfileIds: Record<string, string[]>;
};

/** `profiles` = the Hub list or selection changed (repaint the card); `device` = device sync state only. */
export type S3HubChange = "profiles" | "device";

export type SyncMatch = "add" | "overwrite";

export type S3Target = Pick<S3StorageConfig, "provider" | "region" | "bucket" | "endpoint"> & { accessKeyId?: string };

export type DeviceSyncS3Storage = S3StorageConfig & { secretConfigured: boolean; match: SyncMatch };

export type DeviceSyncS3Pending = "preview" | "push" | "pull" | "remove" | null;

export type DeviceS3Operation = {
  status: "pending" | "done" | "failed";
  action?: SyncMatch;
  error?: string;
};

type DeviceMutation = "push" | "pull" | "remove";

type ServerSnapshot = {
  profiles: S3HubProfile[];
  deviceProfileIds: Record<string, string[]>;
};

export type DeviceSyncS3Preview = {
  deviceOnline: boolean;
  supportsSync: boolean;
  hubProfiles: Array<S3HubProfile & { match: SyncMatch }>;
  deviceStorage: DeviceSyncS3Storage | null;
  snapshot: ServerSnapshot;
};

export type S3HubDevice = { deviceId: string; name: string; online: boolean };

export type S3HubControllerOptions = {
  apiBase: () => string;
  sessionToken: () => string;
  devices?: () => S3HubDevice[];
};

const DEVICE_TARGET = "device";
export { DEVICE_TARGET };

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function emptySnapshot(status: S3HubSnapshot["status"], detail: string | null): S3HubSnapshot {
  return {
    status,
    statusDetail: detail,
    profiles: [],
    selectedProfileId: null,
    deviceProfileIds: {},
  };
}

export function s3TargetKey(config: S3Target): string {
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

function sameTarget(a: S3Target, b: S3Target): boolean {
  return s3TargetKey(a) === s3TargetKey(b);
}

export class S3HubController {
  private snapshot = emptySnapshot("loading", null);
  private listeners = new Set<(change: S3HubChange) => void>();
  private syncPendingByDevice = new Map<string, DeviceSyncS3Pending>();
  private syncErrorByDevice = new Map<string, string | null>();
  private previewByDevice = new Map<string, DeviceSyncS3Preview>();
  private previewRequests = new Map<string, Promise<DeviceSyncS3Preview>>();
  private operations = new Map<string, DeviceS3Operation>();
  private onlineByDevice = new Map<string, boolean>();
  private syncAnnouncements = new Map<string, string>();
  private sendDeviceId = "";

  constructor(private readonly options: S3HubControllerOptions) {}

  getSnapshot(): S3HubSnapshot {
    return clone(this.snapshot);
  }

  getDevices(): S3HubDevice[] {
    return (this.options.devices?.() ?? []).map((device) => ({ ...device }));
  }

  getSyncPending(deviceId: string): DeviceSyncS3Pending {
    return this.syncPendingByDevice.get(deviceId) ?? null;
  }

  getSyncError(deviceId: string): string | null {
    return this.syncErrorByDevice.get(deviceId) ?? null;
  }

  setDeviceOnline(deviceId: string, online: boolean): void {
    this.onlineByDevice.set(deviceId, online);
    const cached = this.previewByDevice.get(deviceId);
    if (cached && cached.deviceOnline !== online) {
      cached.deviceOnline = online;
      this.notify("device");
    }
  }

  getDeviceSyncPreview(deviceId: string): DeviceSyncS3Preview | null {
    const cached = this.previewByDevice.get(deviceId);
    if (!cached) return null;
    const preview = clone(cached);
    if (this.onlineByDevice.get(deviceId) === false) preview.deviceOnline = false;
    if (preview.deviceStorage) {
      preview.deviceStorage.match = this.snapshot.profiles.some((profile) => sameTarget(profile.config, preview.deviceStorage!))
        ? "overwrite"
        : "add";
    }
    preview.hubProfiles = this.snapshot.profiles.map((profile) => ({
      ...profile,
      match: preview.deviceStorage && sameTarget(profile.config, preview.deviceStorage) ? "overwrite" : "add",
    }));
    return preview;
  }

  getDeviceOperation(deviceId: string, kind: DeviceMutation, targetId: string): DeviceS3Operation | null {
    const operation = this.operations.get(this.operationKey(deviceId, kind, targetId));
    return operation ? { ...operation } : null;
  }

  getSyncAnnouncement(deviceId: string): string {
    return this.syncAnnouncements.get(deviceId) ?? "";
  }

  /** Device picked in the Hub detail's "Send to device" picker; kept so a card repaint does not drop it. */
  getSendDevice(): string {
    return this.sendDeviceId;
  }

  setSendDevice(deviceId: string): void {
    this.sendDeviceId = deviceId;
  }

  subscribe(listener: (change: S3HubChange) => void): () => void {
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

  async addProfile(input: { name: string; config: S3ProfileDraft }): Promise<void> {
    const created = await this.request<ServerSnapshot>("/profiles", {
      method: "POST",
      body: JSON.stringify({ profiles: [input] }),
    });
    const newest = created.profiles[created.profiles.length - 1]?.id;
    this.apply(created, newest);
  }

  async updateProfile(profileId: string, patch: { name?: string; config?: S3ProfileDraft }): Promise<void> {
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

  loadDeviceSyncPreview(deviceId: string): Promise<DeviceSyncS3Preview> {
    const inFlight = this.previewRequests.get(deviceId);
    if (inFlight) return inFlight;
    if (this.getSyncPending(deviceId)) return Promise.reject(new Error("A storage operation is still running."));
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

  async pushProfileToDevice(deviceId: string, profileId: string): Promise<{ action: SyncMatch }> {
    return this.mutateDevice(deviceId, "push", profileId, async () => {
      const result = await this.request<{ action: string; profileId: string; snapshot: ServerSnapshot }>(
        `/devices/${encodeURIComponent(deviceId)}/push`,
        { method: "POST", body: JSON.stringify({ profileId }) },
      );
      this.apply(result.snapshot);
      return { action: result.action === "overwritten" ? "overwrite" : "add" };
    });
  }

  async pullStorageFromDevice(deviceId: string, name?: string): Promise<{ action: SyncMatch }> {
    return this.mutateDevice(deviceId, "pull", DEVICE_TARGET, async () => {
      const result = await this.request<{ action: string; profileId: string; snapshot: ServerSnapshot }>(
        `/devices/${encodeURIComponent(deviceId)}/pull`,
        { method: "POST", body: JSON.stringify(name ? { name } : {}) },
      );
      this.apply(result.snapshot, result.profileId);
      return { action: result.action === "overwritten" ? "overwrite" : "add" };
    });
  }

  async removeStorageFromDevice(deviceId: string): Promise<void> {
    await this.mutateDevice(deviceId, "remove", DEVICE_TARGET, async () => {
      const result = await this.request<{ removed: boolean; snapshot: ServerSnapshot }>(
        `/devices/${encodeURIComponent(deviceId)}/remove`,
        { method: "POST", body: JSON.stringify({}) },
      );
      this.apply(result.snapshot);
      return {};
    });
  }

  private async fetchDevicePreview(deviceId: string): Promise<void> {
    const preview = await this.request<DeviceSyncS3Preview>(`/devices/${encodeURIComponent(deviceId)}/sync-preview`);
    const previous = this.previewByDevice.get(deviceId);
    if (preview.deviceOnline || !previous) this.previewByDevice.set(deviceId, preview);
    else previous.deviceOnline = false;
    if (preview.snapshot) this.apply(preview.snapshot, undefined, "device");
  }

  private async mutateDevice<T extends { action?: SyncMatch }>(
    deviceId: string, kind: DeviceMutation, targetId: string, work: () => Promise<T>,
  ): Promise<T> {
    if (this.getSyncPending(deviceId)) throw new Error("A storage operation is still running.");
    const key = this.operationKey(deviceId, kind, targetId);
    const name = kind === "push"
      ? this.snapshot.profiles.find((profile) => profile.id === targetId)?.name ?? "Storage profile"
      : kind === "pull"
        ? this.previewByDevice.get(deviceId)?.deviceStorage?.bucket ?? "storage settings"
        : this.previewByDevice.get(deviceId)?.deviceStorage?.bucket ?? "storage settings";
    this.syncAnnouncements.set(deviceId, `${kind === "push" ? "Sending" : kind === "pull" ? "Copying" : "Deleting"} ${name}…`);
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
    catch (err) { reloadError = `Change saved. Could not reload device storage settings: ${formatSyncError(err)}`; }
    this.operations.set(key, { status: "done", action: result.action });
    this.syncAnnouncements.set(
      deviceId,
      `${kind === "push" ? (result.action === "overwrite" ? "Updated" : "Sent") : kind === "pull" ? "Copied to Relay:" : "Deleted"} ${name}.`,
    );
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

  private setSyncState(deviceId: string, pending: DeviceSyncS3Pending, error: string | null): void {
    this.syncPendingByDevice.set(deviceId, pending);
    this.syncErrorByDevice.set(deviceId, error);
    this.notify("device");
  }

  private apply(server: ServerSnapshot, selectId?: string, change: S3HubChange = "profiles"): void {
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
    const res = await fetch(`${this.options.apiBase()}api/console/s3-hub${path}`, {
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
          : "Update this device to sync storage settings remotely.");
      }
      const error = typeof data.error === "string" ? data.error : `Request failed (${res.status})`;
      throw new Error(typeof data.detail === "string" ? data.detail : error);
    }
    return data as T;
  }

  private notify(change: S3HubChange = "profiles"): void {
    for (const listener of this.listeners) listener(change);
  }
}

function formatSyncError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
