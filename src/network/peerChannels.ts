import type { PeerChannelMessage } from "./types.js";

export const PEER_CHANNEL_HISTORY_MAX = 200;

export function convIdForPeer(shortId: string): string {
  return `peer:${shortId}`;
}

export class PeerChannels {
  private messages = new Map<string, PeerChannelMessage[]>();
  private unread = new Map<string, number>();
  private pending = new Map<string, number>();

  append(message: PeerChannelMessage): PeerChannelMessage {
    const list = this.messages.get(message.convId) ?? [];
    list.push(message);
    if (list.length > PEER_CHANNEL_HISTORY_MAX) list.splice(0, list.length - PEER_CHANNEL_HISTORY_MAX);
    this.messages.set(message.convId, list);
    if (message.direction === "in" && message.phase !== "progress") {
      this.unread.set(message.convId, (this.unread.get(message.convId) ?? 0) + 1);
    }
    return message;
  }

  list(convId: string): PeerChannelMessage[] {
    return [...(this.messages.get(convId) ?? [])];
  }

  latest(convId: string): PeerChannelMessage | undefined {
    const list = this.messages.get(convId);
    return list?.[list.length - 1];
  }

  unreadCount(convId: string): number {
    return this.unread.get(convId) ?? 0;
  }

  markRead(convId: string): void {
    this.unread.delete(convId);
  }

  enqueue(convId: string): boolean {
    const next = (this.pending.get(convId) ?? 0) + 1;
    this.pending.set(convId, next);
    return next === 1;
  }

  finish(convId: string): boolean {
    const next = (this.pending.get(convId) ?? 0) - 1;
    if (next <= 0) {
      this.pending.delete(convId);
      return false;
    }
    this.pending.set(convId, next);
    return true;
  }

  isBusy(convId: string): boolean {
    return (this.pending.get(convId) ?? 0) > 0;
  }

  pendingCount(convId: string): number {
    return this.pending.get(convId) ?? 0;
  }

  clear(): void {
    this.messages.clear();
    this.unread.clear();
    this.pending.clear();
  }
}
