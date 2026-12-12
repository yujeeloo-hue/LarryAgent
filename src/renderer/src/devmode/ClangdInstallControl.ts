import { createLucideIcon, Download } from "../ui/originalIcons.js";
import { compactControlIcon } from "./compactControl.js";
import { claimDevModal } from "./modalLayer.js";
import { t } from "../../../i18n/t.js";

type InstallResult = { ok: true; path: string } | { ok: false; message: string };

export class ClangdInstallControl {
  readonly button = document.createElement("button");
  private popup: HTMLElement | null = null;
  private releaseModal: (() => void) | null = null;
  private root: string | null = null;
  private missing = false;
  private busy = false;
  private generation = 0;

  constructor(
    private readonly options: {
      onInstalled: (root: string) => void;
      onError: (message: string) => void;
    },
  ) {
    this.button.type = "button";
    this.button.className = "devmode-clangd-install";
    this.button.hidden = true;
    this.button.setAttribute("aria-haspopup", "dialog");
    this.button.setAttribute("aria-expanded", "false");
    this.button.append(compactControlIcon(Download));
    this.button.addEventListener("click", () => (this.popup ? this.close() : this.open()));
  }

  update(root: string | null, missing: boolean): void {
    if (root !== this.root) {
      this.generation++;
      this.busy = false;
      this.close(false);
    }
    this.root = root;
    this.missing = missing;
    this.render();
  }

  destroy(): void {
    this.generation++;
    this.close(false);
    this.button.remove();
  }

  private render(): void {
    this.button.hidden = !this.root || !this.missing || !window.jellybot?.clangdInstallLatest;
    this.button.disabled = this.busy;
    this.button.setAttribute("aria-busy", String(this.busy));
    this.button.title = this.busy ? t("Installing clangd…") : t("Install clangd");
    this.button.setAttribute("aria-label", this.busy ? t("Installing clangd…") : t("Install clangd"));
  }

  private open(): void {
    if (this.button.hidden || this.busy) return;
    const popup = document.createElement("div");
    popup.className = "devmode-clangd-install-popover";
    popup.setAttribute("role", "dialog");
    popup.setAttribute("aria-label", t("Install clangd?"));
    const question = document.createElement("div");
    question.className = "devmode-clangd-install-question";
    question.append(createLucideIcon(Download), document.createTextNode(t("Install clangd?")));
    const description = document.createElement("p");
    description.className = "devmode-clangd-install-description";
    description.textContent = t("Adds C++ navigation, completion, and rename to Dev Mode. Downloads LLVM with winget on Windows or Homebrew on macOS.");
    const actions = document.createElement("div");
    actions.className = "devmode-clangd-install-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "devmode-clangd-install-action";
    cancel.textContent = t("Cancel");
    cancel.addEventListener("click", () => this.close());
    const install = document.createElement("button");
    install.type = "button";
    install.className = "devmode-clangd-install-action action-primary";
    install.textContent = t("Install");
    install.addEventListener("click", () => void this.install());
    actions.append(cancel, install);
    popup.append(question, description, actions);
    this.popup = popup;
    document.body.append(popup);
    this.releaseModal = claimDevModal();
    this.button.setAttribute("aria-expanded", "true");
    this.position();
    window.addEventListener("pointerdown", this.onOutside, true);
    window.addEventListener("keydown", this.onKey, true);
    window.addEventListener("resize", this.position);
    window.addEventListener("scroll", this.position, true);
    window.addEventListener("blur", this.onBlur);
    cancel.focus();
  }

  private close(restoreFocus = true): void {
    const wasOpen = this.popup !== null;
    this.popup?.remove();
    this.popup = null;
    this.releaseModal?.();
    this.releaseModal = null;
    this.button.setAttribute("aria-expanded", "false");
    window.removeEventListener("pointerdown", this.onOutside, true);
    window.removeEventListener("keydown", this.onKey, true);
    window.removeEventListener("resize", this.position);
    window.removeEventListener("scroll", this.position, true);
    window.removeEventListener("blur", this.onBlur);
    if (wasOpen && restoreFocus && !this.button.hidden) this.button.focus();
  }

  private readonly position = (): void => {
    if (!this.popup) return;
    const anchor = this.button.getBoundingClientRect();
    const rect = this.popup.getBoundingClientRect();
    const above = anchor.top - rect.height - 8;
    this.popup.style.left = `${Math.max(8, Math.min(anchor.right - rect.width, window.innerWidth - rect.width - 8))}px`;
    this.popup.style.top = `${Math.max(8, Math.min(above >= 8 ? above : anchor.bottom + 8, window.innerHeight - rect.height - 8))}px`;
  };

  private readonly onOutside = (event: PointerEvent): void => {
    if (!this.popup?.contains(event.target as Node) && !this.button.contains(event.target as Node)) this.close(false);
  };

  private readonly onBlur = (): void => this.close(false);

  private readonly onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.close();
    } else if (event.key === "Tab" && this.popup) {
      const buttons = [...this.popup.querySelectorAll("button")];
      const target = event.shiftKey ? buttons[0] : buttons[buttons.length - 1];
      if (document.activeElement === target) {
        event.preventDefault();
        (event.shiftKey ? buttons[buttons.length - 1] : buttons[0])?.focus();
      }
    }
  };

  private async install(): Promise<void> {
    const root = this.root;
    const api = window.jellybot?.clangdInstallLatest;
    if (!root || !api || this.busy) return;
    const generation = this.generation;
    this.close();
    this.busy = true;
    this.render();
    let result: InstallResult;
    try {
      result = await api();
    } catch (error) {
      result = { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
    if (generation !== this.generation) return;
    this.busy = false;
    if (result.ok) {
      this.missing = false;
      this.render();
      this.options.onInstalled(root);
      return;
    }
    this.render();
    this.options.onError(result.message);
  }
}
