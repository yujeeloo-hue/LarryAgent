import { normalizeShortIdInput } from "../network/shortIdInput.js";
import { PEER_TEXT_MAX_CHARS } from "../network/types.js";

export const PEER_MEMBER_PREFIX = "peer:";
export const MAX_PEER_COCO_HOPS = 6;

const WIRE_HEADER_PREFIX = "[[coco-peer-v1 ";
const WIRE_HEADER_RE = /^\[\[coco-peer-v1 (\{[^\n]*\})\]\]\r?\n?([\s\S]*)$/;
const FENCED_CODE_RE = /```[\s\S]*?```/g;
const INLINE_CODE_RE = /`[^`\n]*`/g;
const LEFT_BOUNDARY_RE = /^$|[\s(（[【{,，:：;；!！?？]/;
const RIGHT_BOUNDARY_RE = /^$|[\s)）\]】},，.。:：;；!！?？/]/;

export type PeerSenderRole = "coco" | "user";
export type PeerTargetRole = "coco" | "user";

export type PeerEnvelopeMeta = {
  senderRole: PeerSenderRole;
  senderName: string;
  deviceName: string;
  deviceId: string;
  shortId: string;
  targetRole: PeerTargetRole;
  hop: number;
  inReplyTo?: string | undefined;
};

export type PeerCandidate = {
  shortId: string;
  name: string;
  online?: boolean | undefined;
};

export type ExtractedPeerMention = {
  shortId: string;
  name: string;
  mentionName: string;
};

export function peerMemberId(shortId: string): string {
  return `${PEER_MEMBER_PREFIX}${shortId.trim()}`;
}

export function parsePeerMemberId(memberId: string): string | null {
  if (!memberId.startsWith(PEER_MEMBER_PREFIX)) return null;
  const shortId = memberId.slice(PEER_MEMBER_PREFIX.length).trim();
  return shortId || null;
}

export function formatPeerMentionName(name: string, shortId: string): string {
  const cleanName = name.trim();
  const cleanId = shortId.trim();
  if (!cleanName || cleanName.toUpperCase() === cleanId.toUpperCase()) return cleanId;
  return `${cleanName}(${cleanId})`;
}

export function formatPeerMentionToken(name: string, shortId: string): string {
  return `@${formatPeerMentionName(name, shortId)}`;
}

export function formatPeerSenderLabel(deviceName: string, senderRole: PeerSenderRole): string {
  const cleanName = deviceName.trim() || "Device";
  return senderRole === "coco" ? `${cleanName} · CoCo` : cleanName;
}

export function encodePeerWireEnvelope(meta: PeerEnvelopeMeta, body: string): string {
  const wire: Record<string, unknown> = {
    sr: meta.senderRole === "user" ? "user" : "coco",
    sn: meta.senderName.trim().slice(0, 64) || (meta.senderRole === "user" ? "User" : "CoCo"),
    dn: meta.deviceName.trim().slice(0, 80),
    di: meta.deviceId.trim().slice(0, 120),
    si: meta.shortId.trim().slice(0, 16),
    tr: meta.targetRole === "user" ? "user" : "coco",
    h: Number.isFinite(meta.hop) ? Math.max(0, Math.min(100, Math.floor(meta.hop))) : 0,
  };
  if (meta.inReplyTo && meta.inReplyTo.trim()) {
    wire.rt = meta.inReplyTo.trim().slice(0, 120);
  }
  const header = `${WIRE_HEADER_PREFIX}${JSON.stringify(wire)}]]\n`;
  const maxBody = Math.max(1, PEER_TEXT_MAX_CHARS - header.length);
  return `${header}${body.trim().slice(0, maxBody)}`;
}

export function decodePeerWireEnvelope(
  rawText: string,
  authenticatedFrom: { deviceId: string; name: string; shortId: string },
): { meta: PeerEnvelopeMeta; body: string } {
  const fallbackName = authenticatedFrom.name.trim() || authenticatedFrom.shortId;
  const fallback: PeerEnvelopeMeta = {
    senderRole: "coco",
    senderName: "CoCo",
    deviceName: fallbackName,
    deviceId: authenticatedFrom.deviceId,
    shortId: authenticatedFrom.shortId,
    targetRole: "coco",
    hop: 0,
  };
  const match = WIRE_HEADER_RE.exec(rawText);
  if (!match) {
    return { meta: fallback, body: rawText.trim() };
  }
  try {
    const parsed = JSON.parse(match[1]!) as Record<string, unknown>;
    const senderRole: PeerSenderRole = parsed.sr === "user" ? "user" : "coco";
    const targetRole: PeerTargetRole = parsed.tr === "user" ? "user" : "coco";
    const rawHop = typeof parsed.h === "number" && Number.isFinite(parsed.h) ? Math.floor(parsed.h) : 0;
    const senderName =
      typeof parsed.sn === "string" && parsed.sn.trim()
        ? parsed.sn.trim().slice(0, 64)
        : senderRole === "user"
          ? "User"
          : "CoCo";
    const parsedDeviceName =
      typeof parsed.dn === "string" && parsed.dn.trim() ? parsed.dn.trim().slice(0, 80) : "";
    const inReplyTo =
      typeof parsed.rt === "string" && parsed.rt.trim() ? parsed.rt.trim().slice(0, 120) : undefined;
    return {
      meta: {
        senderRole,
        senderName,
        deviceName: authenticatedFrom.name.trim() || parsedDeviceName || authenticatedFrom.shortId,
        deviceId: authenticatedFrom.deviceId,
        shortId: authenticatedFrom.shortId,
        targetRole,
        hop: Math.max(0, Math.min(100, rawHop)),
        ...(inReplyTo ? { inReplyTo } : {}),
      },
      body: (match[2] ?? "").trim(),
    };
  } catch {
    return { meta: fallback, body: rawText.trim() };
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripCodeBlocks(text: string): string {
  return text
    .replace(FENCED_CODE_RE, match => " ".repeat(match.length))
    .replace(INLINE_CODE_RE, match => " ".repeat(match.length));
}

function findPatternMatchIndex(text: string, pattern: RegExp): number {
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const left = start > 0 ? text[start - 1]! : "";
    const right = end < text.length ? text[end]! : "";
    if (LEFT_BOUNDARY_RE.test(left) && RIGHT_BOUNDARY_RE.test(right)) {
      return start;
    }
    if (match[0].length === 0) pattern.lastIndex += 1;
  }
  return -1;
}

export function extractPeerMentions(
  text: string,
  peers: readonly PeerCandidate[],
  selfShortId?: string,
): ExtractedPeerMention[] {
  if (!text.trim() || !peers.length) return [];
  const cleaned = stripCodeBlocks(text);
  const selfUpper = selfShortId?.trim().toUpperCase() ?? "";
  const eligible = peers.filter(peer => {
    const id = peer.shortId.trim();
    return Boolean(id) && id.toUpperCase() !== selfUpper;
  });
  if (!eligible.length) return [];

  const nameCounts = new Map<string, number>();
  for (const peer of eligible) {
    const key = peer.name.trim().toLowerCase();
    if (key) nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  const hits: Array<{ index: number; peer: PeerCandidate }> = [];
  for (const peer of eligible) {
    const shortId = peer.shortId.trim();
    const name = peer.name.trim();
    const escapedId = escapeRegExp(shortId);
    const patterns: RegExp[] = [];
    if (name && name.toUpperCase() !== shortId.toUpperCase()) {
      const escapedName = escapeRegExp(name);
      patterns.push(new RegExp(`@${escapedName}\\s*[（(]\\s*${escapedId}\\s*[)）]`, "gi"));
    }
    patterns.push(new RegExp(`@${escapedId}`, "gi"));
    if (name && nameCounts.get(name.toLowerCase()) === 1) {
      patterns.push(new RegExp(`@${escapeRegExp(name)}`, "gi"));
    }

    let bestIndex = -1;
    for (const pattern of patterns) {
      const idx = findPatternMatchIndex(cleaned, pattern);
      if (idx >= 0 && (bestIndex === -1 || idx < bestIndex)) {
        bestIndex = idx;
      }
    }
    if (bestIndex >= 0) {
      hits.push({ index: bestIndex, peer });
    }
  }

  if (!hits.length) {
    const genericShort = /@([A-Za-z0-9]{5,7}(?:-[1-9]\d*)?)/g;
    let match: RegExpExecArray | null;
    while ((match = genericShort.exec(cleaned)) !== null) {
      const normalized = normalizeShortIdInput(match[1] ?? "");
      if (!normalized || normalized === selfUpper) continue;
      const start = match.index;
      const end = start + match[0].length;
      const left = start > 0 ? cleaned[start - 1]! : "";
      const right = end < cleaned.length ? cleaned[end]! : "";
      if (!LEFT_BOUNDARY_RE.test(left) || !RIGHT_BOUNDARY_RE.test(right)) continue;
      const peer = eligible.find(item => item.shortId.toUpperCase() === normalized);
      if (peer && !hits.some(hit => hit.peer.shortId === peer.shortId)) {
        hits.push({ index: start, peer });
      }
    }
  }

  hits.sort((a, b) => a.index - b.index);
  const seen = new Set<string>();
  const out: ExtractedPeerMention[] = [];
  for (const { peer } of hits) {
    const key = peer.shortId.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      shortId: peer.shortId,
      name: peer.name,
      mentionName: formatPeerMentionName(peer.name, peer.shortId),
    });
  }
  return out;
}

export function ensurePeerMentionPrefix(text: string, peerName: string, shortId: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const existing = extractPeerMentions(trimmed, [{ name: peerName, shortId }]);
  if (existing.length > 0) return trimmed;
  return `${formatPeerMentionToken(peerName, shortId)} ${trimmed}`;
}
