import {
  ToolCardStacks as SharedToolCardStacks,
  type ToolStackEntry,
  type ToolStackHost,
} from "../../../src/shared/conversationCards/toolCardStacks.js";
import { icon } from "./icons.js";
import { el } from "./render.js";
import { createReasoningBlock } from "./reasoningBlock.js";

/** Slot element that wraps a card which may join a stack. */
export const TOOL_SLOT_CLASS = "conversation-tool-slot";

/** Only these tools collapse into a stack, matching the desktop renderer. */
export const STACKABLE_TOOL_NAMES = ["patch", "write_file"] as const;

const TOOL_LABELS: Record<string, string> = {
  patch: "Patch",
  write_file: "Write file",
  edit_file: "Edit file",
};

function cardOf(slot: HTMLElement): HTMLElement | null {
  const card = slot.firstElementChild;
  return card instanceof HTMLElement ? card : null;
}

function parseChangeCounts(text: string): ToolStackEntry["changes"] {
  const added = /\+(\d+)/.exec(text)?.[1];
  const removed = /[−-](\d+)/.exec(text.replace(/^\+\d+/, ""))?.[1];
  if (!added && !removed) return null;
  return { added: Number(added ?? 0), removed: Number(removed ?? 0) };
}

/** Wraps a stackable card in its slot so stacks can hide/show whole cards. */
export function wrapStackableCard(card: HTMLElement, name: string): HTMLElement {
  if (!(STACKABLE_TOOL_NAMES as readonly string[]).includes(name)) return card;
  const slot = el("div", { class: TOOL_SLOT_CLASS });
  // The card keeps its own `data-tool-call-id`; the slot only needs the tool name
  // so `[data-tool-call-id]` queries keep matching exactly one element.
  slot.dataset.toolName = name;
  slot.append(card);
  return slot;
}

/** Re-tags a slot after its card was rebuilt in place (preview upgrade). */
export function syncSlotIdentity(slot: HTMLElement, card: HTMLElement): void {
  slot.dataset.toolName = card.dataset.toolName ?? slot.dataset.toolName ?? "";
}

const relayStackHost: ToolStackHost = {
  stackIcon: () => el("span", { class: "content-card-tool-icon" }, icon("pencil", 15)),
  chevronIcon: () =>
    el("span", { class: "content-card-tool-result-chevron" }, icon("chevronDown", 14)),
  toolLabel: (name) => TOOL_LABELS[name] ?? name,
  fileChangesLabel: (count) => `${count} file changes`,
  stackEntryOf: (slot) => {
    const name = slot.dataset.toolName ?? "";
    if (!(STACKABLE_TOOL_NAMES as readonly string[]).includes(name)) return null;
    const card = cardOf(slot);
    if (!card || !card.classList.contains("is-success")) return null;
    const changes = card.querySelector(".content-card-tool-result-changes")?.textContent ?? "";
    return { name, changes: parseChangeCounts(changes) };
  },
  // Relay has no per-card memory for manual expansion: stackable cards are
  // always mergeable, and the stack row owns expanding/collapsing its members.
  cardOpenOf: () => false,
  setCardOpen: (slot, open) => {
    const card = cardOf(slot);
    if (card?.tagName === "DETAILS") (card as HTMLDetailsElement).open = open;
  },
  createReasoningBlock: ({ text, mode, stats, toolHints, toolRecords }) =>
    createReasoningBlock({
      text,
      mode,
      stats,
      ...(toolHints.length > 0 ? { toolHints } : {}),
      ...(toolRecords.length > 0 ? { toolRecords } : {}),
    }),
};

export class ToolCardStacks extends SharedToolCardStacks {
  constructor() {
    super((node) => !node.isConnected, relayStackHost);
  }

  /** Reconciles every stackable slot currently under `flow`. */
  reconcileFlow(flow: ParentNode): void {
    this.reconcile([...flow.querySelectorAll<HTMLElement>("." + TOOL_SLOT_CLASS)]);
  }
}
