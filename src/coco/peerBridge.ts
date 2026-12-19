import { convIdForPeer, PeerChannels } from "../network/peerChannels.js";
import type { NetworkDevicesManager } from "../network/networkDevices.js";
import type { PeerEventInboundWire } from "../network/protocol.js";
import {
  PEER_ERROR_NOT_PERMITTED,
  PEER_TEXT_MAX_CHARS,
  type PeerEvent,
  type PeerKind,
  type PeerMessagePayload,
} from "../network/types.js";
import {
  decodePeerWireEnvelope,
  encodePeerWireEnvelope,
  type PeerSenderRole,
  type PeerTargetRole,
} from "./peerMention.js";
import type { CocoCommand } from "./types.js";

export type PeerCallOutcome = { ok: true; result: unknown } | { ok: false; error: string };

export type PeerSendMeta = {
  senderRole?: PeerSenderRole | undefined;
  senderName?: string | undefined;
  targetRole?: PeerTargetRole | undefined;
  hop?: number | undefined;
  inReplyTo?: string | undefined;
};

export type PeerInboundFinish = {
  convId: string;
  messageId: string;
  failedError?: string | undefined;
};

export type PeerInboundReplyNotice = {
  shortId: string;
  fromName: string;
  fromDeviceId: string;
  phase: "final" | "failed";
  text: string;
  messageId: string;
};

export type CocoPeerBridgeDeps = {
  manager: NetworkDevicesManager;
  channels: PeerChannels;
  send: (target: string, kind: PeerKind, text: string, convId: string) => Promise<PeerCallOutcome>;
  sendEvent: (target: string, event: PeerEvent) => void;
  wake: (command: CocoCommand) => void;
  canWake?: (() => { ok: true } | { ok: false; error: string }) | undefined;
  onPeerReply?: ((reply: PeerInboundReplyNotice) => void) | undefined;
  now?: (() => number) | undefined;
  onChanged?: (() => void) | undefined;
};

export type PeerSendResult =
  | { ok: true; shortId: string; peerName: string; messageId: string }
  | { ok: false; error: string };

type QueuedInbound = {
  payload: PeerMessagePayload;
  replyConvId: string;
  body: string;
  senderRole: PeerSenderRole;
  senderName: string;
  targetRole: PeerTargetRole;
  hop: number;
  inReplyTo?: string | undefined;
};

type ActiveInbound = {
  originDeviceId: string;
  shortId: string;
  replyConvId: string;
  messageId: string;
};

const SEEN_INBOUND_LIMIT = 512;

export class CocoPeerBridge {
  private queues = new Map<string, QueuedInbound[]>();
  private active = new Map<string, ActiveInbound>();
  private seenInboundKeys = new Set<string>();

  constructor(private deps: CocoPeerBridgeDeps) {}

  private rememberInbound(key: string): void {
    this.seenInboundKeys.add(key);
    while (this.seenInboundKeys.size > SEEN_INBOUND_LIMIT) {
      const oldest = this.seenInboundKeys.values().next().value;
      if (oldest === undefined) break;
      this.seenInboundKeys.delete(oldest);
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private notify(): void {
    this.deps.onChanged?.();
  }

  handleInbound(payload: PeerMessagePayload): { accepted: boolean; error?: string } {
    const { manager } = this.deps;
    if (!manager.acceptsInbound(payload.from.deviceId, payload.from.keyId)) {
      return { accepted: false, error: PEER_ERROR_NOT_PERMITTED };
    }
    const ready = this.deps.canWake?.();
    if (ready && !ready.ok) {
      return { accepted: false, error: ready.error };
    }
    const shortId = manager.shortIdOf(payload.from.deviceId);
    const localConvId = convIdForPeer(shortId);
    const replyConvId = payload.convId && payload.convId.trim() ? payload.convId.trim() : localConvId;
    const fromName = payload.from.name || shortId;
    const decoded = decodePeerWireEnvelope(payload.text, {
      deviceId: payload.from.deviceId,
      name: fromName,
      shortId,
    });
    if (!decoded.body) {
      return { accepted: false, error: "peer message empty" };
    }
    const dedupKey = payload.messageId
      ? `${payload.from.deviceId}:${payload.messageId}`
      : "";
    if (dedupKey && this.seenInboundKeys.has(dedupKey)) {
      return { accepted: true };
    }

    const item: QueuedInbound = {
      payload,
      replyConvId,
      body: decoded.body,
      senderRole: decoded.meta.senderRole,
      senderName: decoded.meta.senderName,
      targetRole: decoded.meta.targetRole,
      hop: decoded.meta.hop,
      ...(decoded.meta.inReplyTo ? { inReplyTo: decoded.meta.inReplyTo } : {}),
    };

    if (!this.deps.channels.isBusy(localConvId)) {
      this.deps.channels.enqueue(localConvId);
      this.active.set(localConvId, {
        originDeviceId: payload.from.deviceId,
        shortId,
        replyConvId,
        messageId: payload.messageId,
      });
      try {
        this.deps.wake({
          type: "peerInbound",
          shortId,
          fromName: decoded.meta.deviceName,
          fromDeviceId: payload.from.deviceId,
          senderRole: item.senderRole,
          senderName: item.senderName,
          targetRole: item.targetRole,
          hop: item.hop,
          ...(item.inReplyTo ? { inReplyTo: item.inReplyTo } : {}),
          kind: payload.kind,
          text: item.body,
          convId: localConvId,
          messageId: payload.messageId,
          replyConvId,
        });
      } catch (err) {
        if (this.active.get(localConvId)?.messageId === payload.messageId) {
          this.active.delete(localConvId);
          this.deps.channels.finish(localConvId);
        }
        return { accepted: false, error: err instanceof Error ? err.message : String(err) };
      }
      if (dedupKey) this.rememberInbound(dedupKey);
      this.deps.channels.append({
        id: payload.messageId,
        convId: localConvId,
        peerShortId: shortId,
        direction: "in",
        kind: payload.kind,
        text: item.body,
        at: this.now(),
      });
      this.notify();
      return { accepted: true };
    }

    if (dedupKey) this.rememberInbound(dedupKey);
    this.deps.channels.append({
      id: payload.messageId,
      convId: localConvId,
      peerShortId: shortId,
      direction: "in",
      kind: payload.kind,
      text: item.body,
      at: this.now(),
    });
    const queue = this.queues.get(localConvId) ?? [];
    queue.push(item);
    this.queues.set(localConvId, queue);
    this.deps.channels.enqueue(localConvId);
    this.notify();
    return { accepted: true };
  }

  finishInbound(outcome: PeerInboundFinish): void {
    const current = this.active.get(outcome.convId);
    if (!current || current.messageId !== outcome.messageId) return;
    this.active.delete(outcome.convId);
    if (outcome.failedError) {
      const text = outcome.failedError.slice(0, PEER_TEXT_MAX_CHARS);
      this.deps.sendEvent(current.originDeviceId, {
        convId: current.replyConvId,
        messageId: current.messageId,
        phase: "failed",
        text,
      });
    }
    const more = this.deps.channels.finish(outcome.convId);
    if (more) this.startNext(outcome.convId, current.shortId);
    this.notify();
  }

  handleEvent(frame: PeerEventInboundWire): void {
    const { manager, channels } = this.deps;
    if (!manager.acceptsInbound(frame.from.deviceId, frame.from.keyId)) return;
    const shortId = manager.shortIdOf(frame.from.deviceId);
    const localConvId = convIdForPeer(shortId);
    const text = typeof frame.event.text === "string" ? frame.event.text.slice(0, PEER_TEXT_MAX_CHARS) : "";
    channels.append({
      id: `event-${frame.event.messageId}-${frame.event.phase}`,
      convId: localConvId,
      peerShortId: shortId,
      direction: "in",
      kind: "chat",
      text,
      at: this.now(),
      phase: frame.event.phase,
    });
    if (frame.event.phase === "final" || frame.event.phase === "failed") {
      this.deps.onPeerReply?.({
        shortId,
        fromName: frame.from.name || shortId,
        fromDeviceId: frame.from.deviceId,
        phase: frame.event.phase,
        text,
        messageId: frame.event.messageId,
      });
    }
    this.notify();
  }

  async sendMessage(
    peer: string,
    kind: PeerKind,
    text: string,
    meta?: PeerSendMeta,
  ): Promise<PeerSendResult> {
    const { manager, channels } = this.deps;
    const guarded = manager.guard(peer);
    if (!guarded.ok) return { ok: false, error: guarded.error };
    const shortId = guarded.peer.shortId;
    const convId = convIdForPeer(shortId);
    const body = text.trim();
    if (!body) return { ok: false, error: "peer message empty" };
    const self = manager.getSelf();
    const senderRole: PeerSenderRole = meta?.senderRole === "user" ? "user" : "coco";
    const senderName = meta?.senderName?.trim() || (senderRole === "user" ? "User" : "CoCo");
    const targetRole: PeerTargetRole = meta?.targetRole === "user" ? "user" : "coco";
    const wireText = encodePeerWireEnvelope(
      {
        senderRole,
        senderName,
        deviceName: self.name || self.shortId,
        deviceId: self.deviceId,
        shortId: self.shortId,
        targetRole,
        hop: meta?.hop ?? 0,
        ...(meta?.inReplyTo ? { inReplyTo: meta.inReplyTo } : {}),
      },
      body,
    );
    const outcome = await this.deps.send(guarded.peer.deviceId, kind, wireText, convId);
    if (!outcome.ok) return { ok: false, error: outcome.error };
    const remoteId =
      outcome.result && typeof outcome.result === "object" && typeof (outcome.result as { messageId?: unknown }).messageId === "string"
        ? (outcome.result as { messageId: string }).messageId
        : "";
    const messageId = remoteId || `out-${this.now()}-${Math.abs(hashCode(body)) % 10000}`;
    channels.append({
      id: messageId,
      convId,
      peerShortId: shortId,
      direction: "out",
      kind,
      text: body,
      at: this.now(),
    });
    this.notify();
    return { ok: true, shortId, peerName: guarded.peer.name, messageId };
  }

  pendingCount(convId: string): number {
    return this.deps.channels.pendingCount(convId);
  }

  private startNext(convId: string, shortId: string): void {
    const queue = this.queues.get(convId);
    while (queue && queue.length > 0) {
      const next = queue.shift()!;
      if (queue.length === 0) this.queues.delete(convId);
      if (!this.deps.manager.acceptsInbound(next.payload.from.deviceId, next.payload.from.keyId)) {
        this.deps.channels.finish(convId);
        continue;
      }
      const fromName = next.payload.from.name || shortId;
      this.active.set(convId, {
        originDeviceId: next.payload.from.deviceId,
        shortId,
        replyConvId: next.replyConvId,
        messageId: next.payload.messageId,
      });
      try {
        this.deps.wake({
          type: "peerInbound",
          shortId,
          fromName,
          fromDeviceId: next.payload.from.deviceId,
          senderRole: next.senderRole,
          senderName: next.senderName,
          targetRole: next.targetRole,
          hop: next.hop,
          ...(next.inReplyTo ? { inReplyTo: next.inReplyTo } : {}),
          kind: next.payload.kind,
          text: next.body,
          convId,
          messageId: next.payload.messageId,
          replyConvId: next.replyConvId,
        });
        return;
      } catch (err) {
        if (this.active.get(convId)?.messageId === next.payload.messageId) {
          this.active.delete(convId);
        }
        const message = err instanceof Error ? err.message : String(err);
        this.deps.sendEvent(next.payload.from.deviceId, {
          convId: next.replyConvId,
          messageId: next.payload.messageId,
          phase: "failed",
          text: message,
        });
        this.deps.channels.finish(convId);
      }
    }
    this.queues.delete(convId);
    while (this.deps.channels.isBusy(convId)) {
      this.deps.channels.finish(convId);
    }
  }
}

function hashCode(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) hash = (hash * 31 + value.charCodeAt(i)) | 0;
  return hash;
}
