type TranslateTime = (message: string, values?: Record<string, number>) => string;

export function formatRelativeTime(
  fromMs: number,
  nowMs = Date.now(),
  translate: TranslateTime = (message, values) =>
    message.replace(/\{(\w+)\}/g, (placeholder, key: string) => String(values?.[key] ?? placeholder)),
): string {
  const deltaSec = Math.round((nowMs - fromMs) / 1000);
  if (deltaSec < 60) return translate("just now");
  const deltaMin = Math.round(deltaSec / 60);
  if (deltaMin < 60) return translate("{deltaMin}m ago", { deltaMin });
  const deltaHr = Math.round(deltaMin / 60);
  if (deltaHr < 24) return translate("{deltaHr}h ago", { deltaHr });
  const deltaDay = Math.round(deltaHr / 24);
  if (deltaDay === 1) return "yesterday";
  if (deltaDay < 30) return translate("{deltaDay}d ago", { deltaDay });
  const deltaMonth = Math.round(deltaDay / 30);
  if (deltaMonth < 12) return translate("{deltaMonth}mo ago", { deltaMonth });
  const deltaYear = Math.round(deltaMonth / 12);
  return translate("{deltaYear}y ago", { deltaYear });
}
