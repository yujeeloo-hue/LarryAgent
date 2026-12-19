import { t } from "../../../i18n/t.js";
import { formatRelativeTime as formatTime } from "../../../shared/formatRelativeTime.js";

export function formatRelativeTime(fromMs: number, nowMs = Date.now()): string {
  return formatTime(fromMs, nowMs, t);
}
