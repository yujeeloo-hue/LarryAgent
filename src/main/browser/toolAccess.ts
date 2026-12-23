import type { BrowserToolPort } from "../../tools/browser/port.js";

let port: BrowserToolPort | null = null;
let sessionDestroyer: ((sessionId: string) => void) | null = null;

export function setBrowserToolPort(next: BrowserToolPort | null): void {
  port = next;
}

export function getBrowserToolPort(): BrowserToolPort | null {
  return port;
}

export function setBrowserSessionDestroyer(
  fn: ((sessionId: string) => void) | null,
): void {
  sessionDestroyer = fn;
}

export function destroyBrowserSession(sessionId: string): void {
  sessionDestroyer?.(sessionId);
}
