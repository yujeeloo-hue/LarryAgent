import { el } from "./dom.js";

export function renderAvatarElement(
  name: string,
  className: string,
  src?: string,
  options?: { builtIn: boolean },
): HTMLElement {
  const node = el("span", className);
  node.setAttribute("aria-hidden", "true");
  if (src) {
    const img = el("img");
    img.src = src;
    img.alt = "";
    img.draggable = false;
    if (options?.builtIn) img.classList.add("coco-built-in-avatar");
    node.append(img);
  } else {
    node.textContent = Array.from(name.trim())[0]?.toUpperCase() ?? "?";
  }
  return node;
}
