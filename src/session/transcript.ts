import type { AssistantMessage, Message, Session } from "./types.js";

export type TranscriptOwner = Pick<Session, "messages" | "updatedAt">;

export interface TranscriptReader {
  readonly count: number;
  getMessages(): readonly Message[];
  at(index: number): Message | undefined;
  slice(start?: number, end?: number): Message[];
  findById(messageId: string): Message | undefined;
  findIndexById(messageId: string): number;
  findAssistant(messageId: string): AssistantMessage | null;
  last(predicate?: (message: Message) => boolean): Message | undefined;
}

export interface TranscriptWriter {
  append(...messages: Message[]): void;
  insertAt(index: number, ...messages: Message[]): void;
  replaceAll(messages: readonly Message[]): void;
}

export type SessionTranscriptPort = TranscriptReader & TranscriptWriter;

export function createSessionTranscriptPort(
  owner: TranscriptOwner,
  now: () => number = Date.now,
): SessionTranscriptPort {
  return {
    get count(): number {
      return owner.messages.length;
    },
    getMessages(): readonly Message[] {
      return owner.messages;
    },
    at(index: number): Message | undefined {
      return owner.messages.at(index);
    },
    slice(start?: number, end?: number): Message[] {
      return owner.messages.slice(start, end);
    },
    findById(messageId: string): Message | undefined {
      return owner.messages.find((message) => message.id === messageId);
    },
    findIndexById(messageId: string): number {
      return owner.messages.findIndex((message) => message.id === messageId);
    },
    findAssistant(messageId: string): AssistantMessage | null {
      for (const message of owner.messages) {
        if (message.role === "assistant" && message.id === messageId) {
          return message;
        }
      }
      return null;
    },
    last(predicate?: (message: Message) => boolean): Message | undefined {
      if (!predicate) return owner.messages[owner.messages.length - 1];
      for (let i = owner.messages.length - 1; i >= 0; i -= 1) {
        const message = owner.messages[i]!;
        if (predicate(message)) return message;
      }
      return undefined;
    },
    append(...messages: Message[]): void {
      if (messages.length === 0) return;
      owner.messages.push(...messages);
      owner.updatedAt = now();
    },
    insertAt(index: number, ...messages: Message[]): void {
      if (messages.length === 0) return;
      const clamped = Math.max(0, Math.min(index, owner.messages.length));
      owner.messages.splice(clamped, 0, ...messages);
      owner.updatedAt = now();
    },
    replaceAll(messages: readonly Message[]): void {
      owner.messages.splice(0, owner.messages.length, ...messages);
      owner.updatedAt = now();
    },
  };
}
