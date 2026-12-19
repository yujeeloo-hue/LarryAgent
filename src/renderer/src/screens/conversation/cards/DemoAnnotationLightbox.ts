import { X } from "lucide";
import { createLucideIcon } from "../../../ui/originalIcons.js";
import { reconcileKeyedChildren } from "../../../ui/reconcileKeyedChildren.js";

export type DemoAnnotationLightboxImage = {
  src: string;
  label?: string;
};

let activeClose: (() => void) | null = null;

export function openDemoAnnotationLightbox(input: {
  title?: string;
  images: ReadonlyArray<DemoAnnotationLightboxImage>;
  initialIndex?: number;
}): void {
  if (input.images.length === 0) return;
  activeClose?.();

  let index = Math.max(
    0,
    Math.min(input.images.length - 1, input.initialIndex ?? 0),
  );
  let closed = false;

  const overlay = document.createElement("div");
  overlay.className = "demo-anno-lightbox";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", input.title || "Annotated preview");

  const card = document.createElement("div");
  card.className = "demo-anno-lightbox-card";

  const head = document.createElement("div");
  head.className = "demo-anno-lightbox-head";

  const titleEl = document.createElement("span");
  titleEl.className = "demo-anno-lightbox-title";

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "demo-anno-lightbox-close action-ghost";
  closeBtn.setAttribute("aria-label", "Close");
  closeBtn.append(createLucideIcon(X, { size: 15 }));

  head.append(titleEl, closeBtn);

  const body = document.createElement("div");
  body.className = "demo-anno-lightbox-body";

  const img = document.createElement("img");
  img.className = "demo-anno-lightbox-img";
  img.alt = "Annotated preview";

  const switcher = document.createElement("div");
  switcher.className = "demo-anno-lightbox-switcher";

  body.append(img, switcher);
  card.append(head, body);
  overlay.append(card);

  const render = (): void => {
    const current = input.images[index];
    if (!current) return;
    img.src = current.src;
    const baseTitle = input.title || "Annotated preview";
    titleEl.textContent =
      input.images.length > 1
        ? `${baseTitle} · View ${index + 1} of ${input.images.length}`
        : baseTitle;
    const shots = input.images.length > 1 ? input.images : [];
    reconcileKeyedChildren(switcher, shots, {
      key: (_shot, i) => String(i),
      signature: (shot, i) => `${i === index ? 1 : 0}|${shot.label ?? ""}`,
      create: (shot, i) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `demo-anno-lightbox-tab ${i === index ? "action-primary" : "action-ghost"}`;
        btn.textContent = shot.label || `View ${i + 1}`;
        btn.addEventListener("click", () => {
          index = i;
          render();
        });
        return btn;
      },
      update: (btn, shot, i) => {
        btn.className = `demo-anno-lightbox-tab ${i === index ? "action-primary" : "action-ghost"}`;
        btn.textContent = shot.label || `View ${i + 1}`;
      },
    });
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    if (activeClose === close) activeClose = null;
    document.removeEventListener("keydown", onKeyDown, true);
    overlay.remove();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    } else if (input.images.length > 1 && event.key === "ArrowLeft") {
      event.preventDefault();
      index = (index - 1 + input.images.length) % input.images.length;
      render();
    } else if (input.images.length > 1 && event.key === "ArrowRight") {
      event.preventDefault();
      index = (index + 1) % input.images.length;
      render();
    }
  };

  closeBtn.addEventListener("click", close);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });

  activeClose = close;
  document.addEventListener("keydown", onKeyDown, true);
  render();
  document.body.append(overlay);
  closeBtn.focus({ preventScroll: true });
}
