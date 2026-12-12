import { createLucideIcon, type IconNode } from "../../ui/originalIcons.js";
import { el } from "./dom.js";

export function cocoActionMenuItem(icon: IconNode, label: string, onSelect: () => void, danger = false): HTMLButtonElement {
  const item = el("button", `coco-action-menu-item${danger ? " is-danger" : ""}`);
  item.type = "button";
  item.tabIndex = -1;
  item.setAttribute("role", "menuitem");
  item.append(createLucideIcon(icon, { size: 13 }), el("span", "", label));
  item.onclick = onSelect;
  return item;
}

export function mountCocoActionMenu(anchor: HTMLButtonElement, menu: HTMLElement, onClose: () => void): (restoreFocus?: boolean) => void {
  const items = [...menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')];
  let closed = false;
  const close = (restoreFocus = false): void => {
    if (closed) return;
    closed = true;
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", positionMenu);
    menu.remove();
    anchor.setAttribute("aria-expanded", "false");
    onClose();
    if (restoreFocus && anchor.isConnected) anchor.focus({ preventScroll: true });
  };

  const positionMenu = (): void => {
    if (!anchor.isConnected) { close(); return; }
    const rect = anchor.getBoundingClientRect();
    const width = menu.offsetWidth || 160, height = menu.offsetHeight || 132;
    const left = window.innerWidth ? Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width)) : 8;
    const fitsBelow = !window.innerHeight || rect.bottom + 6 + height <= window.innerHeight - 8;
    const top = fitsBelow ? rect.bottom + 6 : Math.max(8, rect.top - height - 6);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  };
  const onPointerDown = (event: Event): void => {
    const target = event.target as Node | null;
    if (target && !menu.contains(target) && !anchor.contains(target)) close();
  };
  const onScroll = (event: Event): void => {
    if (!(event.target instanceof Node && menu.contains(event.target))) close();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === "Tab") { close(true); return; }
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = (current + 1) % items.length; break;
      case "ArrowUp": next = current > 0 ? current - 1 : items.length - 1; break;
      case "Home": next = 0; break;
      case "End": next = items.length - 1; break;
      default: return;
    }
    event.preventDefault();
    items[next]?.focus({ preventScroll: true });
  };

  document.body.append(menu);
  anchor.setAttribute("aria-expanded", "true");
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", positionMenu);
  positionMenu();
  if (!closed) items[0]?.focus({ preventScroll: true });
  return close;
}
