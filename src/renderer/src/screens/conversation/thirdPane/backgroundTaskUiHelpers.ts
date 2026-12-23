import { Check, Square, X, createElement, type IconNode } from "lucide";
import type {
  BackgroundTaskStatus,
  BackgroundTaskSummary,
} from "../../../../../shared/backgroundTasks.js";

const LOCAL_URL_RE =
  /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{2,5})(?:\/[^\s"'<>)\]]*)?/gi;

export function formatBgDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (min < 60) return `${min}m ${String(rem).padStart(2, "0")}s`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return `${hr}h ${String(remMin).padStart(2, "0")}m`;
}

export function formatBgTaskElapsed(
  task: Pick<BackgroundTaskSummary, "status" | "startedAt" | "endedAt">,
  now = Date.now(),
): string {
  const end =
    task.status === "running" ? now : (task.endedAt ?? task.startedAt);
  return formatBgDuration(Math.max(0, end - task.startedAt));
}

export function shortLocalUrlLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host;
  } catch {
    return url.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  }
}

export function createBgLucideIcon(node: IconNode, size = 12): SVGElement {
  return createElement(node, {
    width: size,
    height: size,
    "stroke-width": 1.85,
    "aria-hidden": "true",
  });
}

export function createBgStatusGlyph(
  status: BackgroundTaskStatus,
  options: { pulse?: boolean } = {},
): HTMLSpanElement {
  const wrap = document.createElement("span");
  wrap.className = `tp-bg-status is-${status}`;
  wrap.setAttribute("aria-hidden", "true");
  if (status === "running") {
    const spinner = document.createElement("span");
    spinner.className =
      options.pulse === false ? "tp-bg-spinner is-static" : "tp-bg-spinner";
    wrap.append(spinner);
  } else if (status === "done") {
    wrap.append(createBgLucideIcon(Check, 11));
  } else if (status === "failed") {
    wrap.append(createBgLucideIcon(X, 11));
  } else {
    wrap.append(createBgLucideIcon(Square, 9));
  }
  return wrap;
}

export function appendLinkifiedBgText(
  container: HTMLElement,
  text: string,
  onOpenUrl: (url: string) => void,
): void {
  LOCAL_URL_RE.lastIndex = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LOCAL_URL_RE.exec(text)) !== null) {
    const start = match.index;
    const raw = match[0];
    const url = raw.replace(/[.,;:!?]+$/, "");
    if (start > lastIndex) {
      container.append(document.createTextNode(text.slice(lastIndex, start)));
    }
    const link = document.createElement("a");
    link.className = "tp-bg-log-link";
    link.href = url;
    link.textContent = url;
    link.addEventListener("click", (event) => {
      event.preventDefault();
      onOpenUrl(url);
    });
    container.append(link);
    const trailing = raw.slice(url.length);
    if (trailing) container.append(document.createTextNode(trailing));
    lastIndex = start + raw.length;
  }
  if (lastIndex < text.length) {
    container.append(document.createTextNode(text.slice(lastIndex)));
  }
}
