const EXTERNAL_ICON =
  '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>';

export function appendDemoOpenExternal(
  preview: HTMLElement,
  label: string,
  onOpen: () => void,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "content-card-demo-open-external";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${EXTERNAL_ICON}</svg>`;
  button.addEventListener("click", onOpen);
  preview.append(button);
  return button;
}
