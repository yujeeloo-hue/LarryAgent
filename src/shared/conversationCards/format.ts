/** requestAnimationFrame with a timeout fallback (linkedom / node tests). */
export function requestRaf(fn: () => void): number {
  const g = globalThis as { requestAnimationFrame?: (cb: () => void) => number };
  if (typeof g.requestAnimationFrame === "function") return g.requestAnimationFrame(fn);
  return setTimeout(fn, 16) as unknown as number;
}

export function cancelRaf(handle: number): void {
  const g = globalThis as { cancelAnimationFrame?: (h: number) => void };
  if (typeof g.cancelAnimationFrame === "function") g.cancelAnimationFrame(handle);
  else clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
}

export function formatTokenCount(tokens: number): string {
  const n = Math.max(0, tokens);
  if (n < 1000) return `${Math.round(n)}`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}K`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}
