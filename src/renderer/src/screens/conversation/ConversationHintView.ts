const HINT_DEFAULT_MS = 3200;
const HINT_MIN_MS = 600;

export class ConversationHintView {
  readonly root: HTMLElement;
  private readonly spinEl: HTMLElement;
  private readonly textEl: HTMLElement;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.root = document.createElement("div");
    this.root.className = "conversation-hint";
    this.root.setAttribute("role", "status");
    this.root.setAttribute("aria-live", "polite");
    this.root.setAttribute("aria-atomic", "true");
    this.root.hidden = true;

    this.spinEl = document.createElement("span");
    this.spinEl.className = "conversation-hint-spin";
    this.spinEl.setAttribute("aria-hidden", "true");

    this.textEl = document.createElement("span");
    this.textEl.className = "conversation-hint-text";

    this.root.append(this.spinEl, this.textEl);
  }

  show(
    text: string,
    durationMs = HINT_DEFAULT_MS,
    options?: { spinner?: boolean },
  ): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.clearTimer();
    this.textEl.textContent = trimmed;
    this.root.title = trimmed;
    this.root.classList.toggle("is-spinning", options?.spinner === true);
    this.root.hidden = false;
    this.timer = setTimeout(
      () => this.clear(),
      Math.max(HINT_MIN_MS, durationMs),
    );
  }

  clear(): void {
    this.clearTimer();
    this.root.hidden = true;
    this.root.classList.remove("is-spinning");
    this.textEl.textContent = "";
    this.root.removeAttribute("title");
  }

  destroy(): void {
    this.clear();
    this.root.remove();
  }

  private clearTimer(): void {
    if (this.timer != null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
