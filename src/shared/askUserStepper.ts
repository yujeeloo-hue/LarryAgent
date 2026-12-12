import type { AskUserParsedPrompt, AskUserStepProgress, UserAskAnswer } from "./askUser.js";
import { createAskUserPanel, type AskUserPanelInput } from "./askUserPanel.js";

export type AskUserStepperAnswered = {
  answer: string;
  comment?: string;
  cancelled?: boolean;
};

export type AskUserStepperPending = Omit<
  AskUserPanelInput,
  "onAnswer" | "translate" | "hideQuestion"
> & {
  requestId: string;
};

export type AskUserStepperItem = {
  id: string;
  question: string;
  pendingAsk?: AskUserStepperPending;
  prompt?: AskUserParsedPrompt;
  answered?: AskUserStepperAnswered;
  onAnswer?: (answer: UserAskAnswer) => void;
};

export type AskUserStepperInput = {
  groupKey: string;
  items: readonly AskUserStepperItem[];
  compact?: boolean;
  readonly?: boolean;
  headerLeading?: readonly HTMLElement[];
  headerTitle?: string;
  headerTrailing?: readonly HTMLElement[];
  translate?: (text: string) => string;
};

const MAX_TRACKED_GROUPS = 100;
const lastViewedByGroup = new Map<string, number>();
const summaryExpandedByGroup = new Map<string, boolean>();
const stagedAnswersByGroup = new Map<string, Map<number, UserAskAnswer>>();
const flushingGroups = new Map<string, string>();

function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.set(key, value);
  if (map.size > MAX_TRACKED_GROUPS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function getStagedMap(groupKey: string, create: boolean): Map<number, UserAskAnswer> | undefined {
  let map = stagedAnswersByGroup.get(groupKey);
  if (!map && create) {
    map = new Map<number, UserAskAnswer>();
    remember(stagedAnswersByGroup, groupKey, map);
  }
  return map;
}

function clearGroupState(groupKey: string): void {
  lastViewedByGroup.delete(groupKey);
  stagedAnswersByGroup.delete(groupKey);
  flushingGroups.delete(groupKey);
}

/** Exit auto-flush mode (e.g., when submitting one queued answer fails) while preserving staged answers for retry. */
export function cancelAskUserStepperFlush(groupKey: string): void {
  flushingGroups.delete(groupKey);
}

export function buildAskStepperItemsFromProgress(
  pending: AskUserStepperPending,
  progress: AskUserStepProgress,
  onAnswer: (answer: UserAskAnswer) => void,
): AskUserStepperItem[] {
  const answeredByIndex = new Map(progress.answered.map(entry => [entry.index, entry]));
  const upcomingByIndex = new Map((progress.upcoming ?? []).map(entry => [entry.index, entry]));
  const items: AskUserStepperItem[] = [];
  for (let i = 0; i < progress.total; i += 1) {
    if (i === progress.index) {
      items.push({
        id: pending.requestId,
        question: pending.question,
        pendingAsk: pending,
        onAnswer,
      });
      continue;
    }
    const done = answeredByIndex.get(i);
    if (done) {
      items.push({
        id: `answered-${i}`,
        question: done.question,
        answered: {
          answer: done.answer,
          ...(done.comment ? { comment: done.comment } : {}),
          ...(done.cancelled ? { cancelled: true } : {}),
        },
      });
      continue;
    }
    const next = upcomingByIndex.get(i);
    if (next) {
      items.push({
        id: next.id ?? `upcoming-${i}`,
        question: next.question,
        prompt: {
          question: next.question,
          options: next.options,
          ...(next.optionDetails ? { optionDetails: next.optionDetails } : {}),
          allowCustom: next.allowCustom,
          allowMultiple: next.allowMultiple,
        },
      });
      continue;
    }
    items.push({ id: `upcoming-${i}`, question: "" });
  }
  return items;
}

function makeSvgIcon(kind: "check" | "x" | "chevron", size: number): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute(
    "d",
    kind === "check"
      ? "M20 6 9 17l-5-5"
      : kind === "x"
        ? "M18 6 6 18M6 6l12 12"
        : "m6 9 6 6 6-6",
  );
  svg.append(path);
  return svg;
}

function lockButtonLabel(button: HTMLButtonElement, label: string): void {
  let syncing = false;
  const apply = (): void => {
    if (syncing) return;
    syncing = true;
    try {
      if (button.textContent !== label) button.textContent = label;
    } finally {
      syncing = false;
    }
  };
  apply();
  if (typeof MutationObserver === "function") {
    const observer = new MutationObserver(apply);
    observer.observe(button, { childList: true, characterData: true, subtree: true });
  }
}

function hydrateAskPanel(panel: HTMLElement, saved: UserAskAnswer): void {
  const picks = new Set(
    saved.custom
      ? []
      : saved.selections?.length
        ? saved.selections
        : saved.selected
          ? [saved.selected]
          : [],
  );
  const EventCtor = panel.ownerDocument?.defaultView?.Event ?? globalThis.Event;
  for (const input of panel.querySelectorAll<HTMLInputElement>(".content-card-ask-user-option input")) {
    const shouldCheck = picks.has(input.value);
    if (input.checked !== shouldCheck) {
      input.checked = shouldCheck;
      input.dispatchEvent(new EventCtor("change", { bubbles: true }));
    }
  }
  const textarea = panel.querySelector<HTMLTextAreaElement>(".content-card-ask-user-custom-input");
  if (textarea) {
    const nextValue = saved.custom ? saved.selected : (saved.comment ?? "");
    if (textarea.value !== nextValue) {
      textarea.value = nextValue;
      textarea.dispatchEvent(new EventCtor("input", { bubbles: true }));
    }
  }
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatCount(template: string, count: number): string {
  return template.replace("{count}", String(count));
}

function buildSettledSummary(
  groupKey: string,
  items: readonly AskUserStepperItem[],
  compact: boolean,
  tr: (text: string) => string,
): HTMLElement {
  const card = makeEl("section", `ask-stepper is-settled${compact ? " is-compact" : ""}`);
  card.dataset.askStepperGroup = groupKey;
  let expanded = summaryExpandedByGroup.get(groupKey) ?? true;
  const allCancelled = items.every(item => item.answered?.cancelled);

  const head = makeEl("button", "ask-summary-head");
  head.type = "button";
  head.setAttribute("aria-expanded", String(expanded));
  const mark = makeSvgIcon(allCancelled ? "x" : "check", 14);
  mark.classList.add(allCancelled ? "is-cancelled" : "is-check");
  const title = makeEl(
    "span",
    "ask-summary-title",
    formatCount(tr("Answered · {count}"), items.length),
  );
  const chevron = makeEl("span", "ask-summary-chevron");
  chevron.append(makeSvgIcon("chevron", 14));
  head.append(mark, title, chevron);

  const list = makeEl("div", "ask-summary-list");
  list.hidden = !expanded;
  for (const item of items) {
    const row = makeEl("div", "ask-summary-row");
    row.append(
      makeEl("span", "ask-summary-q", item.question),
      makeEl(
        "span",
        `ask-summary-a${item.answered?.cancelled ? " is-cancelled" : ""}`,
        item.answered?.cancelled
          ? tr("Cancelled")
          : (item.answered?.answer || "—"),
      ),
    );
    if (item.answered?.comment) {
      row.append(makeEl("span", "ask-summary-c", item.answered.comment));
    }
    list.append(row);
  }

  head.addEventListener("click", () => {
    expanded = !expanded;
    remember(summaryExpandedByGroup, groupKey, expanded);
    head.setAttribute("aria-expanded", String(expanded));
    list.hidden = !expanded;
  });

  card.append(head, list);
  return card;
}

export function createAskUserStepperCard(input: AskUserStepperInput): HTMLElement {
  const tr = input.translate ?? ((value: string) => value);
  const { groupKey, items } = input;
  const compact = input.compact === true;
  const readonly = input.readonly === true;
  const total = items.length;
  const activeIndex = items.findIndex(item => Boolean(item.pendingAsk));
  const allSettled = activeIndex < 0 && items.length > 0 && items.every(item => Boolean(item.answered));

  if (allSettled) {
    clearGroupState(groupKey);
    return buildSettledSummary(groupKey, items, compact, tr);
  }

  const existingStaged = getStagedMap(groupKey, false);
  if (existingStaged) {
    for (let i = 0; i < total; i += 1) {
      if (items[i]?.answered) existingStaged.delete(i);
    }
    if (existingStaged.size === 0 && !flushingGroups.has(groupKey)) {
      stagedAnswersByGroup.delete(groupKey);
    }
  }

  const hasAnswerAt = (index: number): boolean =>
    Boolean(items[index]?.answered || getStagedMap(groupKey, false)?.has(index));

  const batchable =
    activeIndex >= 0 &&
    !readonly &&
    items.every(item => Boolean(item.answered || item.pendingAsk || item.prompt));

  let isFlushing = flushingGroups.has(groupKey);
  if (isFlushing && activeIndex >= 0) {
    const activeItem = items[activeIndex]!;
    const pending = activeItem.pendingAsk!;
    const stagedAnswer = getStagedMap(groupKey, false)?.get(activeIndex);
    if (!stagedAnswer) {
      flushingGroups.delete(groupKey);
      isFlushing = false;
    } else if (flushingGroups.get(groupKey) !== pending.requestId) {
      remember(flushingGroups, groupKey, pending.requestId);
      queueMicrotask(() => {
        activeItem.onAnswer?.(stagedAnswer);
      });
    }
  }

  const firstOpenIndex = items.findIndex((_, index) => !hasAnswerAt(index));
  const defaultIndex = activeIndex >= 0 && !batchable
    ? activeIndex
    : firstOpenIndex >= 0
      ? firstOpenIndex
      : activeIndex >= 0
        ? activeIndex
        : Math.max(0, total - 1);

  const previousIndex = lastViewedByGroup.get(groupKey);
  let viewingIndex =
    batchable && previousIndex !== undefined && previousIndex >= 0 && previousIndex < total
      ? previousIndex
      : defaultIndex;
  let direction: "none" | "forward" | "backward" =
    previousIndex === undefined || previousIndex === viewingIndex
      ? "none"
      : viewingIndex > previousIndex
        ? "forward"
        : "backward";
  remember(lastViewedByGroup, groupKey, viewingIndex);

  const card = makeEl("section", `ask-stepper${compact ? " is-compact" : ""}`);
  card.dataset.askStepperGroup = groupKey;
  const headingQuestion = items[viewingIndex]?.question ?? "";
  if (headingQuestion) card.setAttribute("aria-label", headingQuestion);

  const head = makeEl("div", "ask-stepper-head");
  if (input.headerLeading?.length) {
    head.append(...input.headerLeading);
  } else {
    head.append(makeEl("span", "ask-stepper-dot"));
  }
  head.append(makeEl("span", "ask-stepper-label", input.headerTitle ?? tr("Questions")));
  const countEl = makeEl("span", "ask-stepper-count");
  const nav = makeEl("div", "ask-stepper-nav");
  nav.append(countEl);
  if (input.headerTrailing?.length) {
    nav.append(...input.headerTrailing);
  }
  head.append(nav);

  const trailEl = makeEl("div", "ask-stepper-trail");
  const viewport = makeEl("div", "ask-stepper-viewport");
  card.append(head, trailEl, viewport);

  function resolvedDisplay(index: number): { answer: string; comment?: string; cancelled?: boolean; editable: boolean } | null {
    const entry = items[index];
    if (!entry) return null;
    if (entry.answered) {
      return { ...entry.answered, editable: false };
    }
    const staged = getStagedMap(groupKey, false)?.get(index);
    if (staged) {
      return {
        answer: staged.selected,
        ...(staged.comment ? { comment: staged.comment } : {}),
        editable: batchable && !isFlushing,
      };
    }
    return null;
  }

  function startFlush(): void {
    const liveItem = activeIndex >= 0 ? items[activeIndex] : undefined;
    const livePending = liveItem?.pendingAsk;
    const firstAnswer = activeIndex >= 0 ? getStagedMap(groupKey, false)?.get(activeIndex) : undefined;
    if (!liveItem || !livePending || !firstAnswer) return;
    isFlushing = true;
    remember(flushingGroups, groupKey, livePending.requestId);
    renderBody();
    liveItem.onAnswer?.(firstAnswer);
  }

  function handleStepSubmit(stepIndex: number, answer: UserAskAnswer): void {
    if (!batchable) {
      items[stepIndex]?.onAnswer?.(answer);
      return;
    }
    const staged = getStagedMap(groupKey, true)!;
    staged.set(stepIndex, answer);

    const nextAfter = items.findIndex((_, idx) => idx > stepIndex && !hasAnswerAt(idx));
    const nextAny = items.findIndex((_, idx) => !hasAnswerAt(idx));
    const nextIndex = nextAfter >= 0 ? nextAfter : nextAny;
    if (nextIndex >= 0) {
      direction = nextIndex > stepIndex ? "forward" : "backward";
      viewingIndex = nextIndex;
      remember(lastViewedByGroup, groupKey, viewingIndex);
      renderBody();
      return;
    }
    startFlush();
  }

  function renderBody(): void {
    const item = items[viewingIndex];
    countEl.textContent = isFlushing ? `${total} / ${total}` : `${viewingIndex + 1} / ${total}`;

    trailEl.replaceChildren();
    let trailCount = 0;
    for (let i = 0; i < total; i += 1) {
      if (!isFlushing && i === viewingIndex) continue;
      const summary = resolvedDisplay(i);
      if (!summary) continue;
      trailCount += 1;
      const entry = items[i]!;
      let row: HTMLElement;
      if (isFlushing) {
        row = makeEl("div", "ask-stepper-trail-row");
      } else {
        const button = makeEl("button", "ask-stepper-trail-row");
        button.type = "button";
        row = button;
      }
      const iconWrap = makeEl(
        "span",
        `ask-stepper-trail-check${summary.cancelled ? " is-cancelled" : ""}`,
      );
      iconWrap.append(makeSvgIcon(summary.cancelled ? "x" : "check", 12));
      const label = entry.question ? `${i + 1}. ${entry.question}` : `${i + 1}.`;
      row.append(
        iconWrap,
        makeEl("span", "ask-stepper-trail-topic", label),
        makeEl(
          "span",
          "ask-stepper-trail-value",
          summary.cancelled ? tr("Cancelled") : (summary.answer || "—"),
        ),
        ...(!isFlushing
          ? [makeEl("span", "ask-stepper-trail-action", summary.editable ? tr("Edit") : tr("View"))]
          : []),
      );
      if (!isFlushing) {
        row.addEventListener("click", () => {
          if (i === viewingIndex) return;
          direction = i > viewingIndex ? "forward" : "backward";
          viewingIndex = i;
          remember(lastViewedByGroup, groupKey, viewingIndex);
          renderBody();
        });
      }
      trailEl.append(row);
    }
    trailEl.hidden = trailCount === 0;

    if (isFlushing) {
      const waiting = makeEl("div", "ask-stepper-waiting");
      waiting.append(makeEl("span", "ask-stepper-waiting-label", tr("Submitting answers…")));
      viewport.replaceChildren(waiting);
      return;
    }

    const anim = direction === "forward" ? " is-forward" : direction === "backward" ? " is-backward" : "";
    const stage = makeEl("div", `ask-stepper-stage${anim}`);
    direction = "none";

    const editableSource = item?.pendingAsk ?? (batchable && !item?.answered ? item?.prompt : undefined);
    if (editableSource && item) {
      const detail = "detail" in editableSource ? editableSource.detail : undefined;
      const handoffQrPng = "handoffQrPng" in editableSource ? editableSource.handoffQrPng : undefined;
      const handoffPassword = "handoffPassword" in editableSource ? editableSource.handoffPassword : undefined;
      const draftKey = "draftKey" in editableSource && editableSource.draftKey
        ? editableSource.draftKey
        : `${groupKey}:step:${viewingIndex}`;
      const savedStaged = getStagedMap(groupKey, false)?.get(viewingIndex);

      const panelWrap = makeEl(
        "div",
        `ask-stepper-panel${detail?.trim() ? " has-detail" : ""}`,
      );
      const panel = createAskUserPanel({
        question: editableSource.question,
        ...(detail ? { detail } : {}),
        options: editableSource.options,
        ...(editableSource.optionDetails ? { optionDetails: editableSource.optionDetails } : {}),
        allowCustom: editableSource.allowCustom,
        ...(editableSource.allowMultiple !== undefined ? { allowMultiple: editableSource.allowMultiple } : {}),
        ...(handoffQrPng ? { handoffQrPng } : {}),
        ...(handoffPassword ? { handoffPassword } : {}),
        draftKey,
        translate: tr,
        onAnswer: answer => handleStepSubmit(viewingIndex, answer),
      });
      const textarea = panel.querySelector<HTMLTextAreaElement>(".content-card-ask-user-custom-input");
      if (textarea) textarea.rows = 1;
      if (savedStaged) hydrateAskPanel(panel, savedStaged);

      const otherUnanswered = items.filter((_, idx) => idx !== viewingIndex && !hasAnswerAt(idx)).length;
      const pendingSubmitCount = items.filter(entry => !entry.answered).length;
      const confirmBtn = panel.querySelector<HTMLButtonElement>(".content-card-ask-user-confirm");
      if (confirmBtn) {
        if (otherUnanswered > 0) {
          lockButtonLabel(confirmBtn, tr("Next question"));
        } else if (batchable && pendingSubmitCount > 1) {
          lockButtonLabel(confirmBtn, formatCount(tr("Submit all ({count})"), pendingSubmitCount));
        }
      }
      if (readonly) {
        panel.inert = true;
        panel
          .querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>(
            "input, textarea, button",
          )
          .forEach(control => {
            control.disabled = true;
          });
      }
      panelWrap.append(panel);
      stage.append(panelWrap);
    } else if (item?.answered) {
      const review = makeEl("div", "ask-stepper-review");
      if (item.question) {
        review.append(makeEl("p", "ask-stepper-review-q", item.question));
      }
      const chip = makeEl(
        "span",
        `ask-stepper-chip${item.answered.cancelled ? " is-cancelled" : ""}`,
      );
      chip.append(
        makeSvgIcon(item.answered.cancelled ? "x" : "check", 12),
        document.createTextNode(
          item.answered.cancelled ? tr("Cancelled") : (item.answered.answer || "—"),
        ),
      );
      const chips = makeEl("div", "ask-stepper-chips");
      chips.append(chip);
      review.append(chips);
      if (item.answered.comment) {
        review.append(makeEl("p", "ask-stepper-comment", item.answered.comment));
      }
      const foot = makeEl("div", "ask-stepper-review-foot");
      foot.append(makeEl("span", "", item.answered.cancelled ? tr("Cancelled") : tr("Answered")));
      const resumeIndex = batchable
        ? items.findIndex((_, idx) => !hasAnswerAt(idx))
        : activeIndex;
      const targetResume = resumeIndex >= 0 ? resumeIndex : activeIndex;
      if (targetResume >= 0 && targetResume !== viewingIndex) {
        const backBtn = makeEl("button", "ask-stepper-back-btn", tr("Back to current"));
        backBtn.type = "button";
        backBtn.addEventListener("click", () => {
          direction = targetResume > viewingIndex ? "forward" : "backward";
          viewingIndex = targetResume;
          remember(lastViewedByGroup, groupKey, viewingIndex);
          renderBody();
        });
        foot.append(backBtn);
      }
      review.append(foot);
      stage.append(review);
    } else {
      const waiting = makeEl("div", "ask-stepper-waiting");
      if (item?.question) {
        waiting.append(makeEl("p", "ask-stepper-review-q", item.question));
      }
      waiting.append(makeEl("span", "ask-stepper-waiting-label", tr("Loading next question…")));
      stage.append(waiting);
    }

    viewport.replaceChildren(stage);
  }

  renderBody();
  return card;
}
