import {
  STACK_CLASS,
  STACK_REASONING_CLASS,
  ToolCardStacks,
} from "./ToolCardStacks.js";
import {
  VIRTUAL_TOOL_CARD_CLASS,
  MAX_EXPANDED_TOOL_CARDS,
  disposeVirtualToolCard,
  getVirtualToolCardOpen,
  isVirtualToolCard,
  measureVirtualToolCard,
  resumeVirtualToolCard,
  setVirtualToolCardOpen,
  suspendVirtualToolCard,
} from "./cards/virtualToolCard.js";

export class ToolCardViewport {
  private readonly slots = new Set<HTMLElement>();
  private readonly intersection: IntersectionObserver | null;
  private readonly resize: ResizeObserver | null;
  private readonly mutations: MutationObserver | null;
  private readonly stacks: ToolCardStacks;
  private destroyed = false;

  private readonly onToggle = (event: Event): void => {
    const card = event.target;
    if (!(card instanceof HTMLElement) || card.tagName !== "DETAILS") return;
    const slot = card.parentElement;
    if (!slot || !this.slots.has(slot)) return;
    const slots = this.collectSlots(this.list);
    if (getVirtualToolCardOpen(slot)) this.limitExpandedCards(slots, slot);
    this.stacks.reconcile(slots);
  };

  private limitExpandedCards(slots: HTMLElement[], preferred?: HTMLElement): void {
    const open = slots.filter((slot) => getVirtualToolCardOpen(slot) === true);
    let excess = open.length - MAX_EXPANDED_TOOL_CARDS;
    for (const slot of open) {
      if (excess <= 0) break;
      if (slot === preferred) continue;
      setVirtualToolCardOpen(slot, false);
      excess -= 1;
    }
  }

  private collectSlots(root: HTMLElement): HTMLElement[] {
    return [
      ...(isVirtualToolCard(root) ? [root] : []),
      ...root.querySelectorAll<HTMLElement>(`.${VIRTUAL_TOOL_CARD_CLASS}`),
    ];
  }

  constructor(
    scrollport: HTMLElement,
    private readonly list: HTMLElement,
    private readonly isParked: (node: Node) => boolean = () => false,
  ) {
    this.stacks = new ToolCardStacks(isParked);
    this.intersection = typeof IntersectionObserver === "undefined" ? null :
      new IntersectionObserver((entries) => {
        if (this.destroyed) return;
        for (const entry of entries) {
          const slot = entry.target as HTMLElement;
          if (!this.slots.has(slot) || !this.list.contains(slot)) continue;
          if (!entry.isIntersecting && slot.dataset.toolStack !== "hidden") {
            suspendVirtualToolCard(slot, entry.boundingClientRect.height);
          }
        }
        for (const entry of entries) {
          const slot = entry.target as HTMLElement;
          if (!this.slots.has(slot) || !this.list.contains(slot)) continue;
          if (entry.isIntersecting) resumeVirtualToolCard(slot);
        }
      }, { root: scrollport, rootMargin: "0px", threshold: 0 });
    this.resize = typeof ResizeObserver === "undefined" ? null :
      new ResizeObserver((entries) => {
        if (this.destroyed) return;
        for (const entry of entries) {
          const slot = entry.target as HTMLElement;
          if (this.slots.has(slot)) {
            measureVirtualToolCard(slot, entry.borderBoxSize[0]?.blockSize);
          }
        }
      });
    this.mutations = typeof MutationObserver === "undefined" ? null :
      new MutationObserver((records) => {
        if (this.destroyed) return;
        const removed = new Set<HTMLElement>();
        const added = new Set<HTMLElement>();
        let layoutChanged = false;
        for (const record of records) {
          if (
            record.target instanceof HTMLElement &&
            (
              record.target.closest(`.${VIRTUAL_TOOL_CARD_CLASS}`) ||
              record.target.closest(`.${STACK_REASONING_CLASS}`)
            )
          ) {
            continue;
          }
          if (record.type === "attributes") {
            if (
              record.target instanceof HTMLElement &&
              record.target.classList.contains("conversation-reasoning") &&
              !record.target.classList.contains(STACK_REASONING_CLASS) &&
              (
                record.attributeName === "data-mode" ||
                record.attributeName === "data-streaming" ||
                record.target.dataset.toolStack === "hidden"
              )
            ) {
              layoutChanged = true;
            }
            continue;
          }
          if (record.target instanceof HTMLElement &&
              (record.target === list || record.target.matches(".conversation-msg-body, .conversation-flow"))) {
            layoutChanged ||= [...record.removedNodes, ...record.addedNodes].some((node) =>
              node instanceof HTMLElement &&
              !node.classList.contains(STACK_CLASS) &&
              !node.classList.contains(STACK_REASONING_CLASS));
          }
          for (const node of record.removedNodes) {
            if (node instanceof HTMLElement) {
              for (const slot of this.collectSlots(node)) removed.add(slot);
            }
          }
          for (const node of record.addedNodes) {
            if (node instanceof HTMLElement) {
              for (const slot of this.collectSlots(node)) added.add(slot);
            }
          }
        }
        for (const slot of added) {
          if (this.list.contains(slot)) this.observe(slot);
        }
        for (const slot of removed) {
          if (!this.list.contains(slot) && !this.isParked(slot)) this.release(slot);
        }
        if (added.size || removed.size || layoutChanged) {
          const slots = this.collectSlots(list);
          if (added.size || removed.size) this.limitExpandedCards(slots);
          this.stacks.reconcile(slots);
        }
      });
    this.mutations?.observe(list, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "data-mode",
        "data-streaming",
        "data-tool-records",
        "data-tool-hints",
        "data-duration-ms",
        "data-token-count",
      ],
    });
    list.addEventListener("toggle", this.onToggle, true);
    const slots = this.collectSlots(list);
    for (const slot of slots) this.observe(slot);
    this.limitExpandedCards(slots);
    this.stacks.reconcile(slots);
  }

  private observe(slot: HTMLElement): void {
    if (this.slots.has(slot) || !isVirtualToolCard(slot)) return;
    this.slots.add(slot);
    this.intersection?.observe(slot);
    this.resize?.observe(slot);
  }

  private release(slot: HTMLElement): void {
    this.intersection?.unobserve(slot);
    this.resize?.unobserve(slot);
    this.slots.delete(slot);
    disposeVirtualToolCard(slot);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.intersection?.disconnect();
    this.resize?.disconnect();
    this.mutations?.disconnect();
    this.list.removeEventListener("toggle", this.onToggle, true);
    this.stacks.clear();
    for (const slot of this.slots) disposeVirtualToolCard(slot);
    this.slots.clear();
  }
}
