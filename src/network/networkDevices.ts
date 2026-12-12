import { disambiguateShortIds, normalizeShortIdInput, SHORT_ID_LENGTH, shortIdFor } from "./shortId.js";
import {
  PEER_ERROR_DISABLED,
  PEER_ERROR_NOT_PERMITTED,
  PEER_ERROR_OFFLINE,
  PEER_ERROR_UNKNOWN,
  samePeerAvatar,
  sanitizePeerAvatar,
  type NetworkPeerAgentView,
  type NetworkPeerSnapshot,
  type NetworkSnapshot,
  type PeerAvatar,
  type PeerRecord,
  type PeerSummary,
  type PeersFrame,
} from "./types.js";

export type SelfIdentity = {
  deviceId: string;
  name: string;
  keyId?: string | undefined;
  avatar?: PeerAvatar | undefined;
};

export type NetworkDevicesDeps = {
  isEnabled?: (() => boolean) | undefined;
  isRelayEnabled?: (() => boolean) | undefined;
  isRelayConnected?: (() => boolean) | undefined;
  onChanged?: (() => void) | undefined;
  now?: (() => number) | undefined;
};

export type PeerResolution = { ok: true; peer: PeerRecord } | { ok: false; error: string };

export class NetworkDevicesManager {
  private self: SelfIdentity = { deviceId: "", name: "" };
  private peers = new Map<string, PeerRecord>();
  private blocked = new Set<string>();
  private displayIds = new Map<string, string>();

  constructor(private deps: NetworkDevicesDeps = {}) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private isEnabled(): boolean {
    return this.deps.isEnabled?.() ?? true;
  }

  private notify(): void {
    this.deps.onChanged?.();
  }

  setSelf(identity: SelfIdentity): void {
    const avatar = "avatar" in identity ? sanitizePeerAvatar(identity.avatar) : this.self.avatar;
    this.self = {
      ...identity,
      keyId: identity.keyId ?? this.self.keyId,
      ...(avatar ? { avatar } : { avatar: undefined }),
    };
    this.refreshDisplayIds();
    this.notify();
  }

  setSelfAvatar(avatar: PeerAvatar | undefined): void {
    const next = sanitizePeerAvatar(avatar);
    if (samePeerAvatar(this.self.avatar, next)) return;
    this.self = { ...this.self, avatar: next };
    this.notify();
  }

  setKeyId(keyId: string): void {
    if (!keyId || this.self.keyId === keyId) return;
    this.self = { ...this.self, keyId };
    this.notify();
  }

  getSelf(): { deviceId: string; name: string; shortId: string; keyId?: string | undefined } {
    return {
      deviceId: this.self.deviceId,
      name: this.self.name,
      shortId: this.displayIds.get(this.self.deviceId) ?? shortIdFor(this.self.deviceId),
      keyId: this.self.keyId,
    };
  }

  shortIdOf(deviceId: string): string {
    if (deviceId === this.self.deviceId) return this.getSelf().shortId;
    return this.peers.get(deviceId)?.shortId ?? this.displayIds.get(deviceId) ?? shortIdFor(deviceId);
  }

  onPeersFrame(frame: PeersFrame): void {
    if (frame.self?.keyId) this.setKeyId(frame.self.keyId);
    const at = this.now();
    const next = new Map<string, PeerRecord>();
    for (const summary of frame.peers ?? []) {
      if (!summary?.deviceId || summary.deviceId === this.self.deviceId) continue;
      const previous = this.peers.get(summary.deviceId);
      const avatar = sanitizePeerAvatar(summary.avatar);
      next.set(summary.deviceId, {
        ...summary,
        ...(avatar ? { avatar } : { avatar: undefined }),
        shortId: previous?.shortId ?? shortIdFor(summary.deviceId),
        lastSeen: summary.online ? at : (previous?.lastSeen ?? at),
      });
    }
    const previousPeers = this.peers;
    this.peers = next;
    this.refreshDisplayIds();
    const changed = this.peers.size !== previousPeers.size
      || [...this.peers].some(([deviceId, peer]) => !samePeer(previousPeers.get(deviceId), peer));
    if (changed) this.notify();
  }

  markAllOffline(): void {
    let changed = false;
    for (const [deviceId, peer] of this.peers) {
      if (!peer.online) continue;
      this.peers.set(deviceId, { ...peer, online: false });
      changed = true;
    }
    if (changed) this.notify();
  }

  setBlocked(deviceIds: readonly string[]): void {
    this.blocked = new Set(deviceIds.filter(id => typeof id === "string" && id.length > 0));
    this.notify();
  }

  blockedDeviceIds(): string[] {
    return [...this.blocked];
  }

  block(target: string): PeerResolution {
    const resolved = this.resolve(target);
    if (!resolved.ok) return resolved;
    this.blocked.add(resolved.peer.deviceId);
    this.notify();
    return resolved;
  }

  unblock(target: string): PeerResolution {
    const resolved = this.resolve(target);
    if (!resolved.ok) return resolved;
    this.blocked.delete(resolved.peer.deviceId);
    this.notify();
    return resolved;
  }

  isRestricted(_peer: PeerSummary): boolean {
    return false;
  }

  snapshot(): NetworkSnapshot {
    const peers = [...this.peers.values()]
      .map(peer => this.toSnapshotPeer(peer))
      .sort((a, b) => (a.online === b.online ? a.name.localeCompare(b.name) || a.shortId.localeCompare(b.shortId) : a.online ? -1 : 1));
    const relayEnabled = this.deps.isRelayEnabled?.();
    const relayConnected = this.deps.isRelayConnected?.();
    return {
      enabled: this.isEnabled(),
      ...(relayEnabled !== undefined ? { relayEnabled } : {}),
      ...(relayConnected !== undefined ? { relayConnected } : {}),
      selfShortId: this.getSelf().shortId,
      selfName: this.self.name,
      ...(this.self.avatar ? { selfAvatar: this.self.avatar } : {}),
      peers,
    };
  }

  resolveForAgent(): NetworkPeerAgentView[] {
    if (!this.isEnabled()) return [];
    return [...this.peers.values()]
      .filter(peer => !this.blocked.has(peer.deviceId) && (!peer.caps || peer.caps.includes("peer-v1")))
      .sort((a, b) => (a.online === b.online ? a.name.localeCompare(b.name) : a.online ? -1 : 1))
      .map(peer => ({
        shortId: peer.shortId,
        name: peer.name,
        online: peer.online,
        restricted: this.isRestricted(peer),
      }));
  }

  resolve(target: string): PeerResolution {
    const raw = typeof target === "string" ? target.trim() : "";
    if (!raw) return { ok: false, error: PEER_ERROR_UNKNOWN };
    const wantedShort = normalizeShortIdInput(raw);
    if (wantedShort) {
      const exactShort = [...this.peers.values()].find(peer => peer.shortId.toUpperCase() === wantedShort);
      if (exactShort) return { ok: true, peer: exactShort };
    }
    const wantedName = raw.toLowerCase();
    const byName = [...this.peers.values()].filter(peer => peer.name.trim().toLowerCase() === wantedName);
    if (byName.length === 1) return { ok: true, peer: byName[0]! };
    if (byName.length > 1) return { ok: false, error: "ambiguous peer name" };
    if (wantedShort && wantedShort.length === SHORT_ID_LENGTH) {
      const byPrefix = [...this.peers.values()].filter(peer => peer.shortId.toUpperCase().startsWith(wantedShort));
      if (byPrefix.length === 1) return { ok: true, peer: byPrefix[0]! };
      if (byPrefix.length > 1) return { ok: false, error: "ambiguous peer id" };
    }
    return { ok: false, error: PEER_ERROR_UNKNOWN };
  }

  guard(target: string): PeerResolution {
    if (!this.isEnabled()) return { ok: false, error: PEER_ERROR_DISABLED };
    const resolved = this.resolve(target);
    if (!resolved.ok) return resolved;
    const peer = resolved.peer;
    if (!peer.online) return { ok: false, error: PEER_ERROR_OFFLINE };
    if (peer.caps && !peer.caps.includes("peer-v1")) return { ok: false, error: PEER_ERROR_NOT_PERMITTED };
    if (this.blocked.has(peer.deviceId)) return { ok: false, error: PEER_ERROR_NOT_PERMITTED };
    if (this.isRestricted(peer)) return { ok: false, error: PEER_ERROR_NOT_PERMITTED };
    return resolved;
  }

  acceptsInbound(originDeviceId: string, _originKeyId?: string | undefined): boolean {
    if (!this.isEnabled()) return false;
    if (!originDeviceId || originDeviceId === this.self.deviceId) return false;
    if (this.blocked.has(originDeviceId)) return false;
    return true;
  }

  reset(): void {
    this.peers.clear();
    this.displayIds.clear();
    this.notify();
  }

  private toSnapshotPeer(peer: PeerRecord): NetworkPeerSnapshot {
    return {
      shortId: peer.shortId,
      name: peer.name,
      platform: peer.platform,
      version: peer.version,
      online: peer.online,
      restricted: this.isRestricted(peer),
      blocked: this.blocked.has(peer.deviceId),
      lastSeen: peer.lastSeen,
      ...(peer.avatar ? { avatar: peer.avatar } : {}),
    };
  }

  private refreshDisplayIds(): void {
    const ids = [this.self.deviceId, ...this.peers.keys()].filter(id => id.length > 0);
    this.displayIds = disambiguateShortIds(ids);
    for (const [deviceId, peer] of this.peers) {
      this.peers.set(deviceId, { ...peer, shortId: this.displayIds.get(deviceId) ?? peer.shortId });
    }
  }
}

function sameCaps(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((cap, index) => cap === right[index]);
}

function samePeer(left: PeerRecord | undefined, right: PeerRecord): boolean {
  if (!left) return false;
  return left.name === right.name
    && left.platform === right.platform
    && left.version === right.version
    && left.online === right.online
    && left.keyId === right.keyId
    && left.shortId === right.shortId
    && sameCaps(left.caps, right.caps)
    && samePeerAvatar(left.avatar, right.avatar);
}
