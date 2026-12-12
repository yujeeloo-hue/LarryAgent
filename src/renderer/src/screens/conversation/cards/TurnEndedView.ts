import {
  estimateTurnDurationMs,
  formatTurnDuration,
} from "../turnDuration.js";
import { t } from "../../../../../i18n/t.js";

export function createTurnEndedView(
  durationMs: number,
  balanceText?: string | null,
): HTMLElement {
  const root = document.createElement("div");
  root.className = "turn-ended";

  const duration = document.createElement("div");
  duration.className = "turn-ended-duration";
  duration.textContent = t("Completed · {value}", { value: formatTurnDuration(durationMs) });
  root.append(duration);

  const trimmed = balanceText?.trim();
  if (trimmed) {
    const balance = document.createElement("div");
    balance.className = "turn-ended-balance";
    balance.textContent = trimmed;
    root.append(balance);
  }

  return root;
}

export function createTurnEndedViewFromMessages(
  turn: Array<{ createdAt?: number }>,
  balanceText?: string | null,
): HTMLElement | null {
  const durationMs = estimateTurnDurationMs(turn);
  if (durationMs === null) return null;
  return createTurnEndedView(durationMs, balanceText);
}
