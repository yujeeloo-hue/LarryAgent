import type { StreamEnvelope } from "../remote/streamCipher.js";
import type { PeerEvent, PeerKind, PeerSummary } from "./types.js";

export const PEER_CAP = "peer-v1";
export const PEER_TEXT_MAX_CHARS = 8000;
export const PEER_RATE_LIMIT_PER_SEC = 10;

export type PeerOriginWire = {
  deviceId: string;
  name: string;
  keyId?: string | undefined;
};

export type PeersFrameWire = {
  self?: { keyId: string } | undefined;
  peers: PeerSummary[];
};

export type PeerMessageWire = {
  messageId: string;
  from: PeerOriginWire;
  kind: PeerKind;
  text: string;
  convId?: string | undefined;
};

export type PeerRequestWire =
  | {
      type: "peerReq";
      requestId: string;
      to: string;
      kind: PeerKind;
      text: string;
      convId?: string | undefined;
    }
  | {
      type: "peerReq";
      requestId: string;
      enc: StreamEnvelope;
    };

export type PeerEventWire =
  | {
      type: "peerEvent";
      to: string;
      event: PeerEvent;
    }
  | {
      type: "peerEvent";
      enc: StreamEnvelope;
    };

export type PeerResWire =
  | { type: "peerRes"; requestId: string; ok: true; result?: unknown; enc?: StreamEnvelope }
  | { type: "peerRes"; requestId: string; ok: false; error?: string; enc?: StreamEnvelope };

export type PeerEventInboundWire = {
  type: "peerEvent";
  from: PeerOriginWire;
  event: PeerEvent;
};
