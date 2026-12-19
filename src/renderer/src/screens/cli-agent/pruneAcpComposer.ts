/**
 * Strictly prunes unsupported Larry-only menu items (`Auto V2`, `Self-learning`,
 * `Custom graphs`, `Workflows`) from `TaskComposerView.plusMenu` when rendering
 * an ACP CLI Agent screen, and hides agent-unsupported modes (e.g. `Ask` on Antigravity).
 */
export function pruneAcpComposerPlusMenu(
  plusMenu: HTMLElement,
  agentId?: CliAgentId,
): void {
  const hideAsk = agentId === "antigravity";

  // Hide structural Larry-only entries (Auto V2, Custom graphs, Workflows, Self-learning)
  for (const wrap of plusMenu.querySelectorAll<HTMLElement>(".composer-plus-custom-wrap")) {
    wrap.hidden = true;
  }
  for (const item of plusMenu.querySelectorAll<HTMLElement>(
    ".composer-plus-autov2-item, .composer-plus-checkbox-item, .composer-plus-custom-trigger",
  )) {
    item.hidden = true;
  }

  // Fallback text-based pruning (covers minimal DOM harnesses or renamed triggers)
  for (const item of plusMenu.querySelectorAll<HTMLElement>("button")) {
    const mode = item.dataset.mode;
    const text = item.textContent?.trim() ?? "";
    if (mode === "ask" || text.startsWith("Ask")) {
      item.hidden = hideAsk;
      continue;
    }
    if (
      text.startsWith("Auto V2") ||
      text.startsWith("Self-learning") ||
      text.startsWith("Custom graphs") ||
      text.startsWith("Graphs") ||
      text.startsWith("Workflow")
    ) {
      item.hidden = true;
      const parentWrap = item.closest<HTMLElement>(".composer-plus-custom-wrap");
      if (parentWrap) parentWrap.hidden = true;
    }
  }

  // Keep separators clean: hide any leading, trailing, or consecutive separators
  const isVisibleChild = (el: HTMLElement): boolean => {
    if (el.hidden) return false;
    if (el.getAttribute("role") === "group") {
      return Array.from(el.children).some(
        (child) => child instanceof HTMLElement && !child.hidden,
      );
    }
    return true;
  };

  let sawVisibleBefore = false;
  let lastVisibleSep: HTMLElement | null = null;
  for (const child of Array.from(plusMenu.children)) {
    if (!(child instanceof HTMLElement)) continue;
    if (child.classList.contains("composer-plus-menu-separator")) {
      if (!sawVisibleBefore || lastVisibleSep !== null) {
        child.hidden = true;
      } else {
        child.hidden = false;
        lastVisibleSep = child;
      }
      continue;
    }
    if (isVisibleChild(child)) {
      sawVisibleBefore = true;
      lastVisibleSep = null;
    }
  }
  if (lastVisibleSep) {
    lastVisibleSep.hidden = true;
  }
}
