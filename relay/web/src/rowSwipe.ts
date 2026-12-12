type Swipe = {
  pointerId: number;
  row: HTMLElement;
  action: HTMLButtonElement;
  startX: number;
  startY: number;
  startOffset: number;
  width: number;
  actionWidth: number;
  offset: number;
  dragging: boolean;
};

export function installRowSwipe(list: HTMLElement, selectors: {
  row: string;
  content: string;
  action: string;
  fullSwipe?: boolean;
}): () => void {
  const mobile = window.matchMedia?.("(max-width: 768px)");
  let opened: HTMLElement | null = null;
  let swipe: Swipe | null = null;
  let suppressClick = false;

  const setOpen = (row: HTMLElement | null) => {
    if (opened === row) return;
    opened?.classList.remove("is-open");
    opened = row;
    opened?.classList.add("is-open");
  };

  const clearDrag = () => {
    swipe?.row.classList.remove("is-swiping");
    swipe?.row.style.removeProperty("--row-swipe-offset");
    swipe = null;
  };

  list.addEventListener("pointerdown", event => {
    if (!mobile?.matches || !event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    const target = event.target as Element | null;
    const row = target?.closest<HTMLElement>(selectors.row);
    if (row !== opened) setOpen(null);
    const action = row?.querySelector<HTMLButtonElement>(selectors.action);
    if (!row || !action || action.disabled || action.contains(target)) return;
    const actionWidth = action.getBoundingClientRect().width;
    const startOffset = row === opened ? actionWidth : 0;
    swipe = {
      pointerId: event.pointerId, row, action, startX: event.clientX, startY: event.clientY,
      startOffset, width: row.getBoundingClientRect().width, actionWidth,
      offset: startOffset, dragging: false,
    };
  });

  list.addEventListener("pointermove", event => {
    if (!swipe || event.pointerId !== swipe.pointerId) return;
    const horizontal = swipe.startX - event.clientX;
    const vertical = Math.abs(event.clientY - swipe.startY);
    if (!swipe.dragging) {
      if ((vertical >= 10 && vertical > Math.abs(horizontal)) || (horizontal < -10 && !swipe.startOffset)) {
        swipe = null;
        return;
      }
      if (Math.abs(horizontal) < 10 || Math.abs(horizontal) < vertical * 1.35) return;
      swipe.dragging = true;
      swipe.row.classList.add("is-swiping");
      swipe.row.setPointerCapture?.(event.pointerId);
    }
    const limit = selectors.fullSwipe ? swipe.width : swipe.actionWidth;
    swipe.offset = Math.max(0, Math.min(limit, swipe.startOffset + horizontal));
    swipe.row.style.setProperty("--row-swipe-offset", `${swipe.offset}px`);
  });

  const finish = (event: PointerEvent, cancelled: boolean) => {
    if (!swipe || swipe.pointerId !== event.pointerId) return;
    const { row, action, actionWidth, width, offset, dragging } = swipe;
    const triggerAction = selectors.fullSwipe && !cancelled && offset >= Math.max(width * 0.65, actionWidth + 36);
    if (dragging && !cancelled) setOpen(!triggerAction && offset >= actionWidth / 2 ? row : null);
    clearDrag();
    if (!dragging) return;
    suppressClick = !cancelled;
    if (triggerAction) action.click();
  };
  list.addEventListener("pointerup", event => finish(event, false));
  list.addEventListener("pointercancel", event => finish(event, true));
  list.addEventListener("lostpointercapture", event => {
    if (event.target === swipe?.row) finish(event, true);
  });

  list.addEventListener("click", event => {
    if (!mobile?.matches) return;
    const target = event.target as Element | null;
    if (event.detail > 0 && suppressClick) {
      suppressClick = false;
    } else if (opened && target?.closest(selectors.content)?.parentElement === opened) {
      setOpen(null);
    } else {
      if (target?.closest(selectors.action)) setOpen(null);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }, true);

  list.addEventListener("focusin", event => {
    const target = event.target as HTMLElement | null;
    if (mobile?.matches && target?.matches(selectors.action)) setOpen(target.parentElement);
  });
  list.addEventListener("keydown", event => {
    if (!mobile?.matches || !opened || event.key !== "Escape") return;
    const row = opened.querySelector<HTMLElement>(selectors.content);
    setOpen(null);
    row?.focus();
  });

  return () => {
    setOpen(null);
    clearDrag();
    suppressClick = false;
  };
}
