/**
 * Race a promise against a bounded timeout, always clearing the timer when the
 * promise settles so no timer leaks or keeps the Node event loop alive.
 */
export async function waitWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  options?: { unref?: boolean },
): Promise<{ timedOut: false; value: T } | { timedOut: true }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unref = options?.unref !== false;
  try {
    return await Promise.race([
      promise.then((value) => ({ timedOut: false as const, value })),
      new Promise<{ timedOut: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), Math.max(0, timeoutMs));
        if (unref) timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Abortable sleep that always clears its timer if cancelled early.
 * Resolves `true` if the full delay elapsed, `false` if aborted early.
 */
export function sleepAbortable(
  ms: number,
  signal?: AbortSignal,
  options?: { unref?: boolean },
): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  const delay = Math.max(0, ms);
  const unref = options?.unref !== false;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (completed: boolean): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(completed);
    };
    const onAbort = (): void => finish(false);
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => finish(true), delay);
    if (unref) timer.unref?.();
  });
}
