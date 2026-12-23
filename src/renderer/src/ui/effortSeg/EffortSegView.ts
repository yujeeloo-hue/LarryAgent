import "./effort-seg.css";
import { t } from "../../../../i18n/t.js";
import {
  REASONING_LEVEL_ORDER,
  resolveReasoningCapability,
  type ReasoningLevelId,
} from "../../../../llm/reasoningCapability.js";

export type ReasoningEffortLevel = ReasoningLevelId;

type LevelMeta = { short: string; hint: string };

const LEVEL_META: Record<ReasoningEffortLevel, LevelMeta> = {
  off: { short: "OFF", hint: t("Thinking disabled") },
  minimal: { short: "MIN", hint: t("Lightest thinking") },
  low: { short: "LOW", hint: t("Light thinking") },
  medium: { short: "MED", hint: t("Balanced depth") },
  high: { short: "HIGH", hint: t("Deep thinking") },
  xhigh: { short: "XHIGH", hint: t("Deeper than high") },
  max: { short: "MAX", hint: t("Full-strength thinking") },
};

export const EFFORT_SEG_LEVELS: ReadonlyArray<{
  id: ReasoningEffortLevel;
  short: string;
  hint: string;
}> = REASONING_LEVEL_ORDER.map((id) => ({ id, ...LEVEL_META[id] }));

export function effortLevelsForProvider(
  baseUrl: string,
  modelId?: string,
): ReasoningEffortLevel[] {
  return [...resolveReasoningCapability(baseUrl, modelId).levels];
}

export function effortDefaultForProvider(
  baseUrl: string,
  modelId?: string,
): ReasoningEffortLevel {
  return resolveReasoningCapability(baseUrl, modelId).defaultLevel;
}

export function effortLevelShort(level: ReasoningEffortLevel): string {
  return LEVEL_META[level].short;
}

export class EffortSegView {
  readonly root: HTMLElement;
  private readonly thumb: HTMLElement;
  private readonly onSelect: (level: ReasoningEffortLevel) => void;
  private readonly buttons = new Map<ReasoningEffortLevel, HTMLButtonElement>();
  private measureCtx: CanvasRenderingContext2D | null = null;
  private levels: ReasoningEffortLevel[] = EFFORT_SEG_LEVELS.map(
    (entry) => entry.id,
  );
  private level: ReasoningEffortLevel = "low";
  private disabledState = false;

  constructor(options: {
    onSelect: (level: ReasoningEffortLevel) => void;
    ariaLabel?: string;
  }) {
    this.onSelect = options.onSelect;
    this.root = document.createElement("div");
    this.root.className = "effort-seg";
    this.root.setAttribute("role", "radiogroup");
    this.root.setAttribute("aria-label", options.ariaLabel ?? t("Effort"));

    this.thumb = document.createElement("span");
    this.thumb.className = "effort-seg-thumb";
    this.thumb.setAttribute("aria-hidden", "true");
    this.root.append(this.thumb);

    this.renderLevels();
    const fonts = document.fonts;
    fonts?.ready?.then(() => this.measureStopMin()).catch(() => {});
    fonts?.addEventListener?.("loadingdone", () => this.measureStopMin());
    this.root.addEventListener("keydown", (event) => {
      if (this.disabledState) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      const index = this.levels.indexOf(this.level);
      const delta = event.key === "ArrowLeft" ? -1 : 1;
      const nextIndex = Math.min(
        this.levels.length - 1,
        Math.max(0, index + delta),
      );
      const next = this.levels[nextIndex];
      if (next === undefined || next === this.level) return;
      this.setLevelInternal(next);
      this.onSelect(next);
    });
    this.setLevelInternal("low");
  }

  getLevel(): ReasoningEffortLevel {
    return this.level;
  }

  getLevels(): ReasoningEffortLevel[] {
    return [...this.levels];
  }

  setLevels(levels: readonly ReasoningEffortLevel[]): ReasoningEffortLevel {
    const next: ReasoningEffortLevel[] =
      levels.length > 0 ? [...levels] : ["low"];
    const unchanged =
      next.length === this.levels.length &&
      next.every((id, index) => id === this.levels[index]);
    if (!unchanged) {
      this.levels = next;
      this.renderLevels();
    }
    const effective = this.levels.includes(this.level)
      ? this.level
      : this.nearestLevel(this.level);
    this.setLevelInternal(effective);
    return effective;
  }

  setLevel(level: ReasoningEffortLevel): void {
    this.setLevelInternal(
      this.levels.includes(level) ? level : this.nearestLevel(level),
    );
  }

  setDisabled(disabled: boolean): void {
    this.disabledState = disabled;
    for (const button of this.buttons.values()) {
      button.disabled = disabled;
    }
  }

  focus(): void {
    this.buttons.get(this.level)?.focus();
  }

  private nearestLevel(level: ReasoningEffortLevel): ReasoningEffortLevel {
    const target = REASONING_LEVEL_ORDER.indexOf(level);
    let best = this.levels[0] ?? "low";
    let bestScore = Number.POSITIVE_INFINITY;
    for (const candidate of this.levels) {
      const score = Math.abs(REASONING_LEVEL_ORDER.indexOf(candidate) - target);
      if (
        score < bestScore ||
        (score === bestScore &&
          REASONING_LEVEL_ORDER.indexOf(candidate) >
            REASONING_LEVEL_ORDER.indexOf(best))
      ) {
        best = candidate;
        bestScore = score;
      }
    }
    return best;
  }

  private measureStopMin(): void {
    let widest = 0;
    for (const button of this.buttons.values()) {
      widest = Math.max(
        widest,
        this.textExtent(button, "600"),
        this.textExtent(button, "700"),
      );
    }
    this.root.style.setProperty("--effort-stop-min", `${Math.ceil(widest)}px`);
  }

  private textExtent(button: HTMLElement, weight: string): number {
    try {
      const style = getComputedStyle(button);
      const size = parseFloat(style.fontSize);
      const padding =
        parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const spacing = parseFloat(style.letterSpacing);
      const text = button.textContent ?? "";
      if (!text || !Number.isFinite(size) || size <= 0 || !Number.isFinite(padding)) {
        return 0;
      }
      const ctx = this.measureContext();
      if (!ctx) return 0;
      ctx.font = `${weight} ${style.fontSize} ${style.fontFamily}`;
      const ink = ctx.measureText(text).width;
      const tracking = Number.isFinite(spacing) ? spacing * text.length : 0;
      return ink + tracking + padding;
    } catch {
      return 0;
    }
  }

  private measureContext(): CanvasRenderingContext2D | null {
    if (this.measureCtx) return this.measureCtx;
    try {
      this.measureCtx = document.createElement("canvas").getContext("2d");
    } catch {
      this.measureCtx = null;
    }
    return this.measureCtx;
  }

  private renderLevels(): void {
    for (const button of this.buttons.values()) button.remove();
    this.buttons.clear();
    this.root.style.setProperty("--effort-count", String(this.levels.length));
    this.root.dataset.count = String(this.levels.length);
    this.root.hidden = this.levels.length < 2;
    for (const id of this.levels) {
      const meta = LEVEL_META[id];
      const button = document.createElement("button");
      button.type = "button";
      button.className = "effort-seg-item" + (id === "max" ? " is-max" : "");
      button.textContent = meta.short;
      button.title = `${meta.short} — ${meta.hint}`;
      button.setAttribute("role", "radio");
      button.setAttribute("aria-checked", "false");
      button.setAttribute("tabindex", "-1");
      button.disabled = this.disabledState;
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        if (this.disabledState) return;
        this.setLevelInternal(id);
        this.onSelect(id);
      });
      this.buttons.set(id, button);
      this.root.append(button);
    }
    this.measureStopMin();
  }

  private setLevelInternal(level: ReasoningEffortLevel): void {
    this.level = level;
    const index = this.levels.indexOf(level);
    this.thumb.style.setProperty("--i", String(index < 0 ? 0 : index));
    this.root.classList.toggle("is-gold", level === "max");
    this.root.dataset.level = level;
    for (const [id, button] of this.buttons) {
      const checked = id === level;
      button.setAttribute("aria-checked", checked ? "true" : "false");
      button.setAttribute("tabindex", checked ? "0" : "-1");
    }
  }
}
