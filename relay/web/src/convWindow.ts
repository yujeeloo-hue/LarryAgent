import type { Message, Session, SessionMessageWindowInfo } from "./types.js";

export const CONV_WINDOW_TURNS = 5;

export const SESSION_WINDOW_CAP = "session-window-v1";

export function deviceOffersSessionWindow(caps: readonly string[] | null | undefined): boolean {
  if (!Array.isArray(caps) || caps.length === 0) return true;
  return caps.includes(SESSION_WINDOW_CAP);
}

export function mergeWindowedSession(prev: Session | null, next: Session): Session {
  if (!prev || prev.id !== next.id) return next;
  const head = next.messages[0]?.id;
  if (!head) return next;
  const anchor = prev.messages.findIndex((message) => message.id === head);
  if (anchor <= 0) return next;
  return { ...next, messages: [...prev.messages.slice(0, anchor), ...next.messages] };
}

export function mergeWindowedState(input: {
  prev: Session | null;
  prevWindow: SessionMessageWindowInfo | null;
  prevTrimmed?: boolean;
  next: Session;
  nextWindow: SessionMessageWindowInfo | null;
}): {
  session: Session;
  window: SessionMessageWindowInfo | null;
} {
  const { prev, prevWindow, prevTrimmed = false, next, nextWindow } = input;
  if (prevTrimmed || !prev || prev.id !== next.id || nextWindow === null) {
    return { session: next, window: nextWindow };
  }
  const head = next.messages[0]?.id;
  if (!head) return { session: next, window: nextWindow };
  const anchor = prev.messages.findIndex((message) => message.id === head);
  if (anchor <= 0) return { session: next, window: nextWindow };
  const messages = [...prev.messages.slice(0, anchor), ...next.messages];
  const firstMessageId = messages[0]?.id ?? null;
  const window: SessionMessageWindowInfo = prevWindow
    ? {
        firstMessageId: prevWindow.firstMessageId ?? firstMessageId,
        hasMore: prevWindow.hasMore,
        remainingTurns: prevWindow.remainingTurns,
      }
    : {
        firstMessageId,
        hasMore: nextWindow.hasMore,
        remainingTurns: nextWindow.remainingTurns,
      };
  return {
    session: { ...next, messages },
    window,
  };
}

export function withOlderMessages(session: Session, older: readonly Message[]): Session {
  if (older.length === 0) return session;
  const known = new Set(session.messages.map((message) => message.id));
  const head = older.filter((message) => !known.has(message.id));
  if (head.length === 0) return session;
  return { ...session, messages: [...head, ...session.messages] };
}
