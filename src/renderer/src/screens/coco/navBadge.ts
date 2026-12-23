export function formatNavBadgeCount(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  return count > 99 ? "99+" : String(Math.floor(count));
}

export function syncNavBadge(item: HTMLElement, label: string, count: number): void {
  const text = formatNavBadgeCount(count);
  const existing = item.querySelector<HTMLElement>(".coco-nav-badge");
  if (!text) {
    existing?.remove();
    item.removeAttribute("aria-label");
    return;
  }
  const badge = existing ?? (() => {
    const next = item.ownerDocument.createElement("span");
    next.className = "coco-nav-badge";
    next.setAttribute("aria-hidden", "true");
    item.append(next);
    return next;
  })();
  if (badge.dataset.count !== text) badge.dataset.count = text;
  const aria = `${label}, ${Math.floor(count)} waiting`;
  if (item.getAttribute("aria-label") !== aria) item.setAttribute("aria-label", aria);
}
