export type WebContentsLike = {
  isDestroyed(): boolean;
  close(): void;
  debugger?: {
    isAttached(): boolean;
    detach(): void;
  };
};

export type WebContentsViewLike<T extends WebContentsLike = WebContentsLike> = {
  readonly webContents: T | undefined;
};

export function liveWebContents<T extends WebContentsLike>(
  view: WebContentsViewLike<T> | null | undefined,
): T | null {
  if (!view) return null;
  try {
    const wc = view.webContents;
    if (!wc || wc.isDestroyed()) return null;
    return wc;
  } catch {
    return null;
  }
}

export function closeViewSafely(
  view: WebContentsViewLike | null | undefined,
): void {
  const wc = liveWebContents(view);
  if (!wc) return;
  try {
    if (wc.debugger?.isAttached()) {
      wc.debugger.detach();
    }
  } catch {
  }
  try {
    wc.close();
  } catch {
  }
}
