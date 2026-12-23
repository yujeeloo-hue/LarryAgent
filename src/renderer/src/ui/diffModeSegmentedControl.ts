import { t } from "../../../i18n/t.js";

export type DiffLayoutMode = "unified" | "split";

export type DiffModeSegmentedControl = {
  readonly root: HTMLDivElement;
  readonly unifiedButton: HTMLButtonElement;
  readonly splitButton: HTMLButtonElement;
  setActive(mode: DiffLayoutMode): void;
  setAvailable(available: boolean): void;
};

/**
 * Shared Unified / Split diff-layout switch (`.tp-seg` + `.tp-seg-btn`).
 * Used by the Summary Changes tab and the detached Changes / Git History windows;
 * new detached views with a diff-layout switch should reuse this control.
 */
export function createDiffModeSegmentedControl(options: {
  mode: DiffLayoutMode;
  onChange: (mode: DiffLayoutMode) => void;
}): DiffModeSegmentedControl {
  const root = document.createElement("div");
  root.className = "tp-seg";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", t("Diff layout"));

  const makeButton = (mode: DiffLayoutMode, label: string): HTMLButtonElement => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tp-seg-btn";
    button.dataset.mode = mode;
    button.textContent = label;
    button.addEventListener("click", () => options.onChange(mode));
    return button;
  };

  const unifiedButton = makeButton("unified", t("Unified"));
  const splitButton = makeButton("split", t("Split"));
  root.append(unifiedButton, splitButton);

  const setActive = (mode: DiffLayoutMode): void => {
    unifiedButton.classList.toggle("is-on", mode === "unified");
    splitButton.classList.toggle("is-on", mode === "split");
    unifiedButton.setAttribute("aria-pressed", String(mode === "unified"));
    splitButton.setAttribute("aria-pressed", String(mode === "split"));
  };

  const setAvailable = (available: boolean): void => {
    unifiedButton.disabled = !available;
    splitButton.disabled = !available;
  };

  setActive(options.mode);
  setAvailable(true);

  return { root, unifiedButton, splitButton, setActive, setAvailable };
}
