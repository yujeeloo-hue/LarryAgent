import { Check, X } from "lucide";
import { createLucideIcon } from "../../ui/originalIcons.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import { createComposerMenuIcon } from "../../ui/taskComposer/composerMenuIcons.js";
import { normalizeHexColor } from "../../ui/taskComposer/composerAccent.js";
import { t } from "../../../../i18n/t.js";

export type GraphEditorAiAskAnswer = {
  selected: string;
  selections?: string[];
  custom: boolean;
  comment?: string;
};

export type GraphEditorAiAskCardOptions = {
  onAnswer: (
    requestId: string,
    answer: GraphEditorAiAskAnswer | null,
  ) => void;
};

type AskDraft = {
  selected: Set<string>;
  customText: string;
};

type ResolvedAskOption = {
  label: string;
  description?: string;
  recommended?: boolean;
};

function resolveOptions(ask: UserAskRequestPayload): ResolvedAskOption[] {
  if (Array.isArray(ask.optionDetails) && ask.optionDetails.length > 0) {
    return ask.optionDetails.map((opt) => ({
      label: opt.label,
      ...(opt.description ? { description: opt.description } : {}),
      ...(opt.recommended ? { recommended: true } : {}),
    }));
  }
  return ask.options.map((label) => ({ label }));
}

function isInlineTwoChoice(
  ask: UserAskRequestPayload,
  options: readonly ResolvedAskOption[],
): boolean {
  return (
    !ask.allowMultiple &&
    !ask.allowCustom &&
    options.length === 2 &&
    options.every((opt) => !opt.description)
  );
}

function deriveKicker(
  ask: UserAskRequestPayload,
  options: readonly ResolvedAskOption[],
): string {
  const labels = options.map((opt) => opt.label.trim().toLowerCase());
  const isContinueStop =
    !ask.allowCustom &&
    !ask.allowMultiple &&
    labels.length === 2 &&
    labels.includes("continue") &&
    labels.includes("stop");
  if (isContinueStop) {
    return t("Step limit reached");
  }
  return t("Clarification needed");
}

function askSignature(
  ask: UserAskRequestPayload,
  total: number,
): string {
  return JSON.stringify({
    total,
    requestId: ask.requestId,
    question: ask.question,
    detail: ask.detail ?? "",
    options: ask.options,
    optionDetails: ask.optionDetails ?? null,
    allowCustom: ask.allowCustom,
    allowMultiple: ask.allowMultiple,
  });
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable ||
    Boolean(target.closest("input, textarea, select, [contenteditable=true]"))
  );
}

export class GraphEditorAiAskCard {
  readonly root: HTMLElement;
  private readonly kickerEl: HTMLElement;
  private readonly stepEl: HTMLElement;
  private readonly body: HTMLElement;
  private readonly foot: HTMLElement;
  private readonly onWindowKeyDown: (ev: KeyboardEvent) => void;

  private pendingAsks: UserAskRequestPayload[] = [];
  private batchTotal = 0;
  private readonly drafts = new Map<string, AskDraft>();
  private renderedSignature = "";
  private visible = false;
  private destroyed = false;

  constructor(private readonly options: GraphEditorAiAskCardOptions) {
    this.root = document.createElement("section");
    this.root.className = "graph-ai-ask";
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-modal", "false");
    this.root.setAttribute("aria-label", t("Clarification needed"));
    this.root.hidden = true;

    const head = document.createElement("div");
    head.className = "graph-ai-ask-head";

    const headLeft = document.createElement("div");
    headLeft.className = "graph-ai-ask-head-left";

    const icon = document.createElement("span");
    icon.className = "graph-ai-ask-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.append(createComposerMenuIcon("workflow", 17));

    this.kickerEl = document.createElement("span");
    this.kickerEl.className = "graph-ai-ask-kicker";

    this.stepEl = document.createElement("span");
    this.stepEl.className = "graph-ai-ask-step";
    this.stepEl.hidden = true;

    headLeft.append(icon, this.kickerEl, this.stepEl);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "graph-ai-ask-close";
    closeBtn.setAttribute("aria-label", t("Skip question"));
    closeBtn.title = t("Skip question");
    closeBtn.append(createLucideIcon(X, { size: 14 }));
    closeBtn.addEventListener("click", () => this.submitCurrent(true));

    head.append(headLeft, closeBtn);

    this.body = document.createElement("div");
    this.body.className = "graph-ai-ask-body";

    this.foot = document.createElement("div");
    this.foot.className = "graph-ai-ask-foot";

    this.root.append(head, this.body, this.foot);

    this.onWindowKeyDown = (ev) => this.handleKeyDown(ev);
    window.addEventListener("keydown", this.onWindowKeyDown);
  }

  isVisible(): boolean {
    return this.visible;
  }

  setAccentColor(color: string | null | undefined): void {
    const normalized = normalizeHexColor(color);
    if (normalized) {
      this.root.style.setProperty("--graph-ai-accent", normalized);
    } else {
      this.root.style.removeProperty("--graph-ai-accent");
    }
  }

  setPendingAsks(
    asks: readonly UserAskRequestPayload[],
    running: boolean,
  ): void {
    const next = running ? [...asks] : [];
    const activeIds = new Set(next.map((item) => item.requestId));
    for (const id of this.drafts.keys()) {
      if (!activeIds.has(id)) {
        this.drafts.delete(id);
      }
    }
    this.pendingAsks = next;
    const active = this.pendingAsks[0] ?? null;
    if (!active) {
      this.batchTotal = 0;
      if (this.visible) {
        this.clearCard();
      }
      return;
    }
    this.batchTotal = Math.max(this.batchTotal, this.pendingAsks.length);

    const sig = `${this.batchTotal}:${askSignature(active, this.pendingAsks.length)}`;
    if (this.visible && sig === this.renderedSignature) {
      return;
    }
    this.visible = true;
    this.root.hidden = false;
    this.renderedSignature = sig;
    this.render(active);
  }

  escape(): boolean {
    return this.visible;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener("keydown", this.onWindowKeyDown);
    this.drafts.clear();
    this.pendingAsks = [];
    this.root.remove();
  }

  private getOrCreateDraft(
    ask: UserAskRequestPayload,
    options: readonly ResolvedAskOption[],
  ): AskDraft {
    const existing = this.drafts.get(ask.requestId);
    if (existing) return existing;
    const selected = new Set<string>();
    const recommended = options.find((opt) => opt.recommended);
    if (recommended) {
      selected.add(recommended.label);
    }
    const created: AskDraft = { selected, customText: "" };
    this.drafts.set(ask.requestId, created);
    return created;
  }

  private canConfirm(
    ask: UserAskRequestPayload,
    options: readonly ResolvedAskOption[],
    draft: AskDraft,
  ): boolean {
    if (draft.selected.size > 0) return true;
    return (ask.allowCustom || options.length === 0) && draft.customText.trim().length > 0;
  }

  private toggleOption(
    ask: UserAskRequestPayload,
    label: string,
    draft: AskDraft,
  ): void {
    if (ask.allowMultiple) {
      if (draft.selected.has(label)) {
        draft.selected.delete(label);
      } else {
        draft.selected.add(label);
      }
    } else {
      draft.selected.clear();
      draft.selected.add(label);
      draft.customText = "";
    }
    this.render(ask);
  }

  private submitCurrent(skipped: boolean): void {
    const ask = this.pendingAsks[0];
    if (!ask || !this.visible) return;
    const options = resolveOptions(ask);
    const draft = this.getOrCreateDraft(ask, options);
    let answer: GraphEditorAiAskAnswer | null = null;
    if (!skipped) {
      if (!this.canConfirm(ask, options, draft)) return;
      const ordered = options
        .map((opt) => opt.label)
        .filter((label) => draft.selected.has(label));
      const trimmedCustom = draft.customText.trim();
      if (ask.allowMultiple) {
        if (ordered.length > 0) {
          answer = {
            selected: ordered.join(", "),
            selections: ordered,
            custom: false,
            ...(trimmedCustom ? { comment: trimmedCustom } : {}),
          };
        } else {
          answer = { selected: trimmedCustom, custom: true };
        }
      } else if (ordered.length > 0) {
        answer = { selected: ordered[0]!, custom: false };
      } else {
        answer = { selected: trimmedCustom, custom: true };
      }
    }
    const requestId = ask.requestId;
    this.drafts.delete(requestId);
    this.setPendingAsks(
      this.pendingAsks.filter((item) => item.requestId !== requestId),
      true,
    );
    this.options.onAnswer(requestId, answer);
  }

  private handleKeyDown(ev: KeyboardEvent): void {
    if (!this.visible || ev.isComposing || ev.ctrlKey || ev.metaKey || ev.altKey) {
      return;
    }
    if (!this.root.isConnected || isEditableTarget(ev.target)) return;
    const ask = this.pendingAsks[0];
    if (!ask) return;
    const options = resolveOptions(ask);
    const draft = this.getOrCreateDraft(ask, options);

    if (ev.key.length === 1 && ev.key >= "1" && ev.key <= "9") {
      const idx = Number.parseInt(ev.key, 10) - 1;
      const opt = options[idx];
      if (!opt) return;
      ev.preventDefault();
      ev.stopPropagation();
      this.toggleOption(ask, opt.label, draft);
      return;
    }

    if (
      ev.key === "Enter" &&
      !ev.shiftKey &&
      !(ev.target instanceof HTMLButtonElement) &&
      this.canConfirm(ask, options, draft)
    ) {
      ev.preventDefault();
      ev.stopPropagation();
      this.submitCurrent(false);
    }
  }

  private clearCard(): void {
    this.visible = false;
    this.renderedSignature = "";
    this.root.hidden = true;
    this.body.replaceChildren();
    this.foot.replaceChildren();
  }

  private render(ask: UserAskRequestPayload): void {
    const options = resolveOptions(ask);
    const draft = this.getOrCreateDraft(ask, options);
    const kicker = deriveKicker(ask, options);
    const total = this.pendingAsks.length;

    this.kickerEl.textContent = kicker;
    this.root.setAttribute("aria-label", kicker);
    this.stepEl.hidden = this.batchTotal <= 1;
    const stepNumber = Math.max(1, this.batchTotal - total + 1);
    this.stepEl.textContent = this.batchTotal > 1 ? `${stepNumber} / ${this.batchTotal}` : "";

    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.className = "graph-ai-ask-btn is-primary";
    confirmBtn.textContent = total > 1 ? t("Next") : t("Confirm");
    confirmBtn.disabled = !this.canConfirm(ask, options, draft);
    confirmBtn.addEventListener("click", () => this.submitCurrent(false));

    this.renderBody(ask, options, draft, confirmBtn);
    this.renderFoot(ask, options, confirmBtn);
  }

  private renderBody(
    ask: UserAskRequestPayload,
    options: readonly ResolvedAskOption[],
    draft: AskDraft,
    confirmBtn: HTMLButtonElement,
  ): void {
    const nodes: HTMLElement[] = [];
    const questionEl = document.createElement("p");
    questionEl.className = "graph-ai-ask-question";
    questionEl.textContent = ask.question;
    nodes.push(questionEl);

    if (ask.detail) {
      const detailEl = document.createElement("p");
      detailEl.className = "graph-ai-ask-detail";
      detailEl.textContent = ask.detail;
      nodes.push(detailEl);
    }

    const optionButtons: HTMLButtonElement[] = [];
    if (options.length > 0) {
      const list = document.createElement("div");
      const inline = isInlineTwoChoice(ask, options);
      list.className = `graph-ai-ask-options${inline ? " is-inline" : ""}`;
      list.setAttribute("role", ask.allowMultiple ? "group" : "radiogroup");

      reconcileKeyedChildren(
        list,
        options.map((opt, idx) => ({ opt, idx })),
        {
          key: ({ opt }) => opt.label,
          create: ({ opt, idx }) => {
            const selected = draft.selected.has(opt.label);
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = `graph-ai-ask-option${ask.allowMultiple ? " is-multi" : ""}${selected ? " is-selected" : ""}`;
            btn.setAttribute("role", ask.allowMultiple ? "checkbox" : "radio");
            btn.setAttribute("aria-checked", selected ? "true" : "false");

            const indicator = document.createElement("span");
            indicator.className = "graph-ai-ask-indicator";
            indicator.setAttribute("aria-hidden", "true");
            if (ask.allowMultiple) {
              if (selected) indicator.append(createLucideIcon(Check, { size: 10 }));
            } else {
              const dot = document.createElement("span");
              dot.className = "graph-ai-ask-indicator-dot";
              indicator.append(dot);
            }

            const copy = document.createElement("span");
            copy.className = "graph-ai-ask-option-copy";
            const top = document.createElement("span");
            top.className = "graph-ai-ask-option-top";
            const labelEl = document.createElement("span");
            labelEl.className = "graph-ai-ask-option-label";
            labelEl.textContent = opt.label;
            top.append(labelEl);
            if (opt.recommended) {
              const recEl = document.createElement("span");
              recEl.className = "graph-ai-ask-rec";
              recEl.textContent = t("Recommended");
              top.append(recEl);
            }
            copy.append(top);
            if (opt.description) {
              const descEl = document.createElement("span");
              descEl.className = "graph-ai-ask-option-desc";
              descEl.textContent = opt.description;
              copy.append(descEl);
            }

            btn.append(indicator, copy);
            if (idx < 9) {
              const keyEl = document.createElement("span");
              keyEl.className = "graph-ai-ask-key";
              keyEl.setAttribute("aria-hidden", "true");
              keyEl.textContent = String(idx + 1);
              btn.append(keyEl);
            }

            btn.addEventListener("click", () => {
              this.toggleOption(ask, opt.label, draft);
            });
            optionButtons.push(btn);
            return btn;
          },
          update: () => {},
        },
      );
      nodes.push(list);
    }

    const openEnded = options.length === 0;
    if (openEnded || ask.allowCustom) {
      const wrap = document.createElement("div");
      wrap.className = "graph-ai-ask-custom-wrap";
      const input = document.createElement("textarea");
      input.className = "graph-ai-ask-custom-input";
      input.rows = openEnded ? 2 : 1;
      input.value = draft.customText;
      input.placeholder = openEnded
        ? t("Type your answer…")
        : ask.allowMultiple
          ? t("Optional extra note or constraint…")
          : t("Or type another answer…");
      const autoGrow = () => {
        input.style.height = "auto";
        input.style.height = `${Math.min(96, Math.max(openEnded ? 56 : 36, input.scrollHeight))}px`;
      };
      input.addEventListener("input", () => {
        draft.customText = input.value;
        if (!ask.allowMultiple && draft.customText.trim()) {
          draft.selected.clear();
          for (const btn of optionButtons) {
            btn.classList.remove("is-selected");
            btn.setAttribute("aria-checked", "false");
          }
        }
        confirmBtn.disabled = !this.canConfirm(ask, options, draft);
        autoGrow();
      });
      input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
          ev.preventDefault();
          ev.stopPropagation();
          if (this.canConfirm(ask, options, draft)) {
            this.submitCurrent(false);
          }
        }
      });
      wrap.append(input);
      nodes.push(wrap);
      if (draft.customText) {
        requestAnimationFrame(() => autoGrow());
      }
    }

    this.body.replaceChildren(...nodes);
  }

  private renderFoot(
    ask: UserAskRequestPayload,
    options: readonly ResolvedAskOption[],
    confirmBtn: HTMLButtonElement,
  ): void {
    const openEnded = options.length === 0;
    const hintEl = document.createElement("span");
    hintEl.className = "graph-ai-ask-hint";
    hintEl.textContent = openEnded
      ? t("Enter to confirm")
      : ask.allowMultiple
        ? t("Choose one or more")
        : t("Press 1–{max} · Enter to confirm", {
            max: Math.min(9, options.length),
          });

    const actions = document.createElement("div");
    actions.className = "graph-ai-ask-actions";

    const skipBtn = document.createElement("button");
    skipBtn.type = "button";
    skipBtn.className = "graph-ai-ask-btn is-ghost";
    skipBtn.textContent = t("Skip");
    skipBtn.addEventListener("click", () => this.submitCurrent(true));

    actions.append(skipBtn, confirmBtn);
    this.foot.replaceChildren(hintEl, actions);
  }
}
