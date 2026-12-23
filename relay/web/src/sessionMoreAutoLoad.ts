/**
 * Phone auto-load for the session list.
 *
 * On phones the idle "Show more" footer is an invisible strip (see mobile.css), so the only trigger is
 * its box entering the session scroller — including the strip sitting behind the FAB at the very end,
 * because the FAB clearance is padding inside the scroller. Loading and failed footers are never
 * armed, which keeps a failed request from retrying itself.
 */
export function observeSessionMoreAutoLoad(input: {
  scroller: Element | null;
  buttons: ArrayLike<HTMLButtonElement>;
  load: (workspaceId: string) => void;
}): () => void {
  if (!input.scroller || typeof IntersectionObserver === "undefined") return () => {};
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const button = entry.target as HTMLButtonElement;
      if (button.dataset.state !== "more") continue;
      const workspaceId = button.dataset.workspaceId;
      if (workspaceId) input.load(workspaceId);
    }
  }, { root: input.scroller, rootMargin: "0px" });
  for (const button of Array.from(input.buttons)) {
    if (button.dataset.state === "more") observer.observe(button);
  }
  return () => observer.disconnect();
}
