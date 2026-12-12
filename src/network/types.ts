export type PeerKind = "chat" | "task";

export type PeerEventPhase = "progress" | "final" | "failed";

export type PeerAvatar =
  | { presetId: string }
  | { dataUrl: string };

export const PEER_AVATAR_DATA_URL_MAX_CHARS = 360_000;

export function sanitizePeerAvatar(raw: unknown): PeerAvatar | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const candidate = raw as { presetId?: unknown; dataUrl?: unknown };
  if (typeof candidate.presetId === "string" && /^[a-z0-9-]{1,32}$/.test(candidate.presetId)) {
    return { presetId: candidate.presetId };
  }
  if (
    typeof candidate.dataUrl === "string"
    && candidate.dataUrl.length <= PEER_AVATAR_DATA_URL_MAX_CHARS
    && /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(candidate.dataUrl)
  ) {
    return { dataUrl: candidate.dataUrl };
  }
  return undefined;
}

export function samePeerAvatar(left: PeerAvatar | undefined, right: PeerAvatar | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if ("presetId" in left && "presetId" in right) return left.presetId === right.presetId;
  if ("dataUrl" in left && "dataUrl" in right) return left.dataUrl === right.dataUrl;
  return false;
}

export type PeerSummary = {
  deviceId: string;
  name: string;
  platform: string;
  version: string;
  online: boolean;
  keyId?: string | undefined;
  caps?: string[] | undefined;
  avatar?: PeerAvatar | undefined;
};

export type PeersFrame = {
  self?: { keyId?: string | undefined } | undefined;
  peers: PeerSummary[];
};

export type PeerOrigin = {
  deviceId: string;
  name: string;
  keyId?: string | undefined;
};

export type PeerMessagePayload = {
  messageId: string;
  from: PeerOrigin;
  kind: PeerKind;
  text: string;
  convId?: string | undefined;
};

export type PeerEvent = {
  convId: string;
  messageId: string;
  phase: PeerEventPhase;
  text?: string | undefined;
};

export type PeerRecord = PeerSummary & {
  shortId: string;
  lastSeen: number;
};

export type NetworkPeerSnapshot = {
  shortId: string;
  name: string;
  platform: string;
  version: string;
  online: boolean;
  restricted: boolean;
  blocked: boolean;
  lastSeen: number;
  avatar?: PeerAvatar | undefined;
};

export type NetworkSnapshot = {
  enabled: boolean;
  relayEnabled?: boolean | undefined;
  relayConnected?: boolean | undefined;
  selfShortId: string;
  selfName: string;
  selfAvatar?: PeerAvatar | undefined;
  peers: NetworkPeerSnapshot[];
};

export type NetworkPeerAgentView = {
  shortId: string;
  name: string;
  online: boolean;
  restricted: boolean;
};

export type PeerChannelMessage = {
  id: string;
  convId: string;
  peerShortId: string;
  direction: "in" | "out";
  kind: PeerKind;
  text: string;
  at: number;
  phase?: PeerEventPhase | undefined;
};

export const PEER_CAPS = "peer-v1";
export const PEER_TEXT_MAX_CHARS = 8000;
export const PEER_ERROR_UNKNOWN = "peer unknown";
export const PEER_ERROR_OFFLINE = "peer offline";
export const PEER_ERROR_NOT_PERMITTED = "peer not permitted";
export const PEER_ERROR_DISABLED = "network disabled";
export const PEER_ERROR_NO_COCO = "peer messaging requires CoCo";
