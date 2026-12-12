import {
  readReasoningBlockSnapshot,
  setReasoningBlockSnapshot,
  type ReasoningBlockSnapshot,
  type ReasoningBlockStats,
  type ReasoningToolRecord,
} from "./reasoningBlock.js";

/**
 * Collapses a run of consecutive write/patch cards into one summary row and
 * merges the reasoning blocks that sit around them into a single block.
 *
 * The DOM shape is shared with the desktop renderer; everything that differs
 * between the two surfaces (icon artwork, localized labels, how a card exposes
 * its open state, how a reasoning block is created) is injected through
 * `ToolStackHost`.
 */

export const STACK_CLASS = "conversation-tool-stack";
export const STACK_REASONING_CLASS = "conversation-tool-stack-reasoning";
export const MAX_TURN_TOOL_HINTS = 24;

export type ToolStackEntry = {
  name: string;
  changes: { added: number; removed: number } | null;
};

export type ToolStackHost = {
  /** Leading glyph of the stack summary row. */
  stackIcon(): Element;
  /** Chevron glyph of the stack summary row. */
  chevronIcon(): Element;
  /** Localized display name of a tool, e.g. "Patch". */
  toolLabel(name: string): string;
  /** Localized "N file changes" summary. */
  fileChangesLabel(count: number): string;
  /** Stack metadata for one card slot, or null when it cannot join a stack. */
  stackEntryOf(slot: HTMLElement): ToolStackEntry | null;
  /** Whether the card inside the slot is expanded (null = not expandable). */
  cardOpenOf(slot: HTMLElement): boolean | null;
  /** Expand/collapse the card inside the slot. */
  setCardOpen(slot: HTMLElement, open: boolean): void;
  /** Builds a reasoning block bound to the surface host. */
  createReasoningBlock(input: {
    text: string;
    mode: "expanded" | "collapsed";
    stats: ReasoningBlockStats;
    toolHints: string[];
    toolRecords: ReasoningToolRecord[];
  }): HTMLElement;
};

type Member = { slot: HTMLElement; entry: ToolStackEntry };
type Stack = {
  button: HTMLButtonElement;
  title: HTMLElement;
  hint: HTMLElement;
  changes: HTMLElement;
  added: HTMLElement;
  removed: HTMLElement;
  slots: HTMLElement[];
  thoughts: HTMLElement[];
  reasoningBlock: HTMLElement | null;
  reasoningSignature: string;
  open: boolean;
};

function pushToolHint(hints: string[], hint: string): void {
  if (hints[hints.length - 1] === hint) return;
  hints.push(hint);
  if (hints.length > MAX_TURN_TOOL_HINTS) hints.splice(0, hints.length - MAX_TURN_TOOL_HINTS);
}

function isStackChrome(node: Element | null): boolean {
  return Boolean(
    node && (
      node.classList.contains(STACK_CLASS) ||
      node.classList.contains(STACK_REASONING_CLASS)
    ),
  );
}

function isMergeableReasoningBlock(node: Element | null): node is HTMLElement {
  if (!(node instanceof HTMLElement)) return false;
  if (!node.classList.contains("conversation-reasoning")) return false;
  if (node.classList.contains(STACK_REASONING_CLASS)) return false;
  if (node.hidden) return false;
  if (node.dataset.mode === "streaming" || node.dataset.streaming === "1") return false;
  if (node.classList.contains("is-open") || node.dataset.mode === "expanded") return false;
  return true;
}

function extractReasoningOnlyRow(row: Element | null): HTMLElement[] | null {
  if (!(row instanceof HTMLElement)) return null;
  if (!row.classList.contains("conversation-msg-assistant")) return null;
  const body = row.firstElementChild;
  if (
    !(body instanceof HTMLElement) ||
    !body.classList.contains("conversation-msg-body") ||
    row.childElementCount !== 1
  ) {
    return null;
  }
  const thoughts: HTMLElement[] = [];
  for (const child of Array.from(body.children)) {
    if (isStackChrome(child)) continue;
    if (!isMergeableReasoningBlock(child)) return null;
    thoughts.push(child);
  }
  return thoughts.length > 0 ? thoughts : null;
}

function extractFlowThoughts(node: Element | null): HTMLElement[] | null {
  if (isMergeableReasoningBlock(node)) return [node];
  return extractReasoningOnlyRow(node);
}

function bridgeBetween(previous: HTMLElement, next: HTMLElement): HTMLElement[] | null {
  const thoughts: HTMLElement[] = [];
  if (previous.parentElement === next.parentElement) {
    let node = previous.nextElementSibling;
    while (node && node !== next) {
      if (isStackChrome(node)) {
        node = node.nextElementSibling;
        continue;
      }
      if (!isMergeableReasoningBlock(node)) return null;
      thoughts.push(node);
      node = node.nextElementSibling;
    }
    return node === next ? thoughts : null;
  }

  const previousBody = previous.parentElement;
  const nextBody = next.parentElement;
  const previousRow = previousBody?.parentElement;
  const nextRow = nextBody?.parentElement;
  if (
    !previousBody?.classList.contains("conversation-msg-body") ||
    !nextBody?.classList.contains("conversation-msg-body") ||
    !previousRow?.classList.contains("conversation-msg-assistant") ||
    !nextRow?.classList.contains("conversation-msg-assistant") ||
    previousRow.parentElement !== nextRow.parentElement
  ) {
    return null;
  }

  for (let node = previous.nextElementSibling; node; node = node.nextElementSibling) {
    if (isStackChrome(node)) continue;
    if (!isMergeableReasoningBlock(node)) return null;
    thoughts.push(node);
  }

  let row = previousRow.nextElementSibling;
  while (row && row !== nextRow) {
    if (isStackChrome(row)) {
      row = row.nextElementSibling;
      continue;
    }
    const rowThoughts = extractFlowThoughts(row);
    if (!rowThoughts) return null;
    thoughts.push(...rowThoughts);
    row = row.nextElementSibling;
  }
  if (row !== nextRow) return null;

  for (let node = nextBody.firstElementChild; node && node !== next; node = node.nextElementSibling) {
    if (isStackChrome(node)) continue;
    if (!isMergeableReasoningBlock(node)) return null;
    thoughts.push(node);
  }

  return thoughts;
}

function collectLeadingThoughts(first: HTMLElement): HTMLElement[] {
  const inlineReversed: HTMLElement[] = [];
  let hitBlocker = false;
  for (let node = first.previousElementSibling; node; node = node.previousElementSibling) {
    if (isStackChrome(node)) continue;
    if (!isMergeableReasoningBlock(node)) {
      hitBlocker = true;
      break;
    }
    inlineReversed.push(node);
  }
  const inline = inlineReversed.reverse();
  if (hitBlocker) return inline;

  const body = first.parentElement;
  const row = body?.parentElement;
  if (
    !body?.classList.contains("conversation-msg-body") ||
    !row?.classList.contains("conversation-msg-assistant")
  ) {
    return inline;
  }

  const flowGroupsReversed: HTMLElement[][] = [];
  for (let prevRow = row.previousElementSibling; prevRow; prevRow = prevRow.previousElementSibling) {
    if (isStackChrome(prevRow)) continue;
    const rowThoughts = extractFlowThoughts(prevRow);
    if (!rowThoughts) break;
    flowGroupsReversed.push(rowThoughts);
  }
  const flowThoughts = flowGroupsReversed.reverse().flat();
  return [...flowThoughts, ...inline];
}

function mergeReasoningSnapshots(thoughts: HTMLElement[]): {
  snapshot: ReasoningBlockSnapshot;
  signature: string;
  hasContent: boolean;
} {
  const chunks: string[] = [];
  const toolHints: string[] = [];
  const toolRecords: ReasoningToolRecord[] = [];
  let durationMs = 0;
  let sawDuration = false;
  let tokenCount = 0;
  let sawTokens = false;

  for (const thought of thoughts) {
    const snap = readReasoningBlockSnapshot(thought);
    const trimmed = snap.text.trim();
    if (trimmed) chunks.push(trimmed);
    if (typeof snap.stats.durationMs === "number" && Number.isFinite(snap.stats.durationMs)) {
      durationMs += snap.stats.durationMs;
      sawDuration = true;
    }
    if (
      typeof snap.stats.tokenCount === "number" &&
      Number.isFinite(snap.stats.tokenCount) &&
      snap.stats.tokenCount > 0
    ) {
      tokenCount += snap.stats.tokenCount;
      sawTokens = true;
    }
    for (const hint of snap.toolHints) pushToolHint(toolHints, hint);
    if (snap.toolRecords.length > 0) {
      toolRecords.push(...snap.toolRecords);
    } else if (snap.toolHints.length > 0) {
      for (const hint of snap.toolHints) toolRecords.push({ id: hint, hint });
    }
  }

  const text = chunks.join("\n\n");
  const stats: ReasoningBlockStats = {
    ...(sawDuration ? { durationMs } : {}),
    ...(sawTokens ? { tokenCount } : {}),
  };
  const snapshot: ReasoningBlockSnapshot = { text, stats, toolHints, toolRecords };
  const hasContent = text.length > 0 || toolRecords.length > 0 || toolHints.length > 0;
  const signature = JSON.stringify([
    text,
    sawDuration ? durationMs : null,
    sawTokens ? tokenCount : null,
    toolHints,
    toolRecords,
  ]);
  return { snapshot, signature, hasContent };
}

function hasVisibleSiblingBefore(slot: HTMLElement): boolean {
  for (let node = slot.previousElementSibling; node; node = node.previousElementSibling) {
    if (node instanceof HTMLElement && node.dataset.toolStack === "hidden") continue;
    if (node instanceof HTMLElement && node.hidden) continue;
    return true;
  }
  return false;
}

function paintStack(stack: Stack): void {
  stack.button.setAttribute("aria-expanded", String(stack.open));
  for (const [index, slot] of stack.slots.entries()) {
    slot.dataset.toolStack = !stack.open ? "hidden" :
      index === stack.slots.length - 1 ? "last" : "row";
    if (!stack.open || !slot.parentElement?.classList.contains("conversation-msg-body")) {
      delete slot.dataset.toolStackJoin;
    } else {
      slot.dataset.toolStackJoin = hasVisibleSiblingBefore(slot) ? "part" : "msg";
    }
  }
}

export class ToolCardStacks {
  private byButton = new Map<Element, Stack>();
  private bySlot = new Map<HTMLElement, Stack>();
  private byThought = new Map<HTMLElement, Stack>();

  constructor(
    private readonly isParked: (node: Node) => boolean,
    private readonly host: ToolStackHost,
  ) {}

  private syncStackReasoning(stack: Stack, thoughts: HTMLElement[], startOpen: boolean): void {
    stack.thoughts = thoughts;
    for (const thought of thoughts) thought.dataset.toolStack = "hidden";

    if (thoughts.length === 0) {
      stack.reasoningBlock?.remove();
      stack.reasoningBlock = null;
      stack.reasoningSignature = "";
      return;
    }

    const { snapshot, signature, hasContent } = mergeReasoningSnapshots(thoughts);
    if (!hasContent) {
      stack.reasoningBlock?.remove();
      stack.reasoningBlock = null;
      stack.reasoningSignature = "";
      return;
    }

    if (!stack.reasoningBlock) {
      const block = this.host.createReasoningBlock({
        text: snapshot.text,
        mode: startOpen ? "expanded" : "collapsed",
        stats: snapshot.stats,
        toolHints: snapshot.toolHints,
        toolRecords: snapshot.toolRecords,
      });
      if (snapshot.toolHints.length > 0) {
        block.dataset.toolHints = JSON.stringify(snapshot.toolHints);
      }
      block.classList.add(STACK_REASONING_CLASS);
      block.dataset.toolStackReasoning = "1";
      stack.reasoningBlock = block;
      stack.reasoningSignature = signature;
    } else if (stack.reasoningSignature !== signature) {
      setReasoningBlockSnapshot(stack.reasoningBlock, snapshot);
      stack.reasoningSignature = signature;
    }

    if (
      stack.reasoningBlock.parentElement !== stack.button.parentElement ||
      stack.reasoningBlock.nextElementSibling !== stack.button
    ) {
      stack.button.before(stack.reasoningBlock);
    }
  }

  private createStack(): Stack {
    const button = document.createElement("button");
    button.type = "button";
    button.className = STACK_CLASS + " content-card-tool-result-summary";
    const left = document.createElement("span");
    left.className = "content-card-tool-result-left";
    const icon = this.host.stackIcon();
    icon.classList.add("content-card-tool-icon");
    const title = document.createElement("span");
    title.className = "content-card-tool-name";
    const hint = document.createElement("span");
    hint.className = "content-card-tool-result-hint";
    left.append(icon, title, hint);

    const right = document.createElement("span");
    right.className = "content-card-tool-result-right";
    const changes = document.createElement("span");
    changes.className = "content-card-tool-result-changes";
    const added = document.createElement("span");
    added.className = "is-add";
    const removed = document.createElement("span");
    removed.className = "is-del";
    changes.append(added, removed);
    const chevron = this.host.chevronIcon();
    chevron.classList.add("content-card-tool-result-chevron");
    right.append(changes, chevron);
    button.append(left, right);

    const stack: Stack = {
      button,
      title,
      hint,
      changes,
      added,
      removed,
      slots: [],
      thoughts: [],
      reasoningBlock: null,
      reasoningSignature: "",
      open: false,
    };
    button.addEventListener("click", () => {
      stack.open = !stack.open;
      if (!stack.open) {
        for (const slot of stack.slots) this.host.setCardOpen(slot, false);
      }
      paintStack(stack);
    });
    return stack;
  }

  private updateStackSummary(stack: Stack, members: Member[]): void {
    const names = new Set<string>();
    let added = 0;
    let removed = 0;
    let hasCounts = false;
    for (const { entry } of members) {
      names.add(entry.name);
      if (!entry.changes) continue;
      hasCounts = true;
      added += entry.changes.added;
      removed += entry.changes.removed;
    }
    const hint = (["patch", "write_file"] as const)
      .filter((name) => names.has(name))
      .map((name) => this.host.toolLabel(name)).join(" · ");
    const labels = [
      [stack.title, this.host.fileChangesLabel(members.length)],
      [stack.hint, hint],
      [stack.added, `+${added}`],
      [stack.removed, `−${removed}`],
    ] as const;
    for (const [element, label] of labels) {
      if (element.textContent !== label) element.textContent = label;
    }
    stack.changes.hidden = !hasCounts;
  }

  reconcile(slots: HTMLElement[]): void {
    const nextByButton = new Map<Element, Stack>();
    const nextBySlot = new Map<HTMLElement, Stack>();
    const nextByThought = new Map<HTMLElement, Stack>();
    for (const [button, stack] of this.byButton) {
      if (!this.isParked(button)) continue;
      nextByButton.set(button, stack);
      for (const slot of stack.slots) nextBySlot.set(slot, stack);
      for (const thought of stack.thoughts) nextByThought.set(thought, stack);
    }

    const replaced = new Map<string, Stack>();
    for (const [slot, stack] of this.bySlot) {
      const id = slot.dataset.toolCallId;
      if (id && !slot.parentElement) replaced.set(id, stack);
    }
    const previousStack = (slot: HTMLElement) => this.bySlot.get(slot) ??
      replaced.get(slot.dataset.toolCallId ?? "");

    let run: Member[] = [];
    let runIntervening: HTMLElement[] = [];
    const finishRun = () => {
      if (run.length >= 2) {
        const first = run[0]!.slot;
        const anchor = first.previousElementSibling;
        const candidates = [
          ...(anchor ? [this.byButton.get(anchor)] : []),
          ...run.map(({ slot }) => previousStack(slot)),
        ].filter((stack): stack is Stack => !!stack && !nextByButton.has(stack.button));
        const stack = candidates.find((candidate) => candidate.open) ?? candidates[0] ?? this.createStack();
        const wasReasoningOpen = candidates.some((candidate) =>
          candidate.reasoningBlock?.classList.contains("is-open"),
        );
        stack.slots = run.map(({ slot }) => slot);
        stack.open ||= stack.slots.some((slot) => this.host.cardOpenOf(slot) === true);
        this.updateStackSummary(stack, run);
        if (stack.button.nextElementSibling !== first) first.before(stack.button);
        const thoughts = runIntervening.length > 0
          ? [...collectLeadingThoughts(first), ...runIntervening]
          : [];
        this.syncStackReasoning(stack, thoughts, wasReasoningOpen);
        paintStack(stack);
        nextByButton.set(stack.button, stack);
        for (const slot of stack.slots) nextBySlot.set(slot, stack);
        for (const thought of stack.thoughts) nextByThought.set(thought, stack);
      }
      run = [];
      runIntervening = [];
    };

    for (const slot of slots) {
      const entry = this.host.stackEntryOf(slot);
      const open = this.host.cardOpenOf(slot);
      if (!entry || (open !== false && !previousStack(slot))) {
        finishRun();
        continue;
      }
      const previous = run[run.length - 1]?.slot;
      if (previous) {
        const bridged = bridgeBetween(previous, slot);
        if (!bridged) finishRun();
        else runIntervening.push(...bridged);
      }
      run.push({ slot, entry });
    }
    finishRun();

    for (const slot of this.bySlot.keys()) {
      if (!nextBySlot.has(slot)) {
        delete slot.dataset.toolStack;
        delete slot.dataset.toolStackJoin;
      }
    }
    for (const thought of this.byThought.keys()) {
      if (!nextByThought.has(thought)) delete thought.dataset.toolStack;
    }
    for (const [button, stack] of this.byButton) {
      if (!nextByButton.has(button)) {
        button.remove();
        stack.reasoningBlock?.remove();
      }
    }
    this.byButton = nextByButton;
    this.bySlot = nextBySlot;
    this.byThought = nextByThought;
  }

  clear(): void {
    for (const slot of this.bySlot.keys()) {
      delete slot.dataset.toolStack;
      delete slot.dataset.toolStackJoin;
    }
    for (const thought of this.byThought.keys()) delete thought.dataset.toolStack;
    for (const [button, stack] of this.byButton) {
      button.remove();
      stack.reasoningBlock?.remove();
    }
    this.bySlot.clear();
    this.byThought.clear();
    this.byButton.clear();
  }
}
