import { t } from "../../../i18n/t.js";
export class EditorDiffView {
  readonly root: HTMLElement;
  readonly editorHost: HTMLElement;
  private readonly headings: HTMLElement;
  private readonly notice: HTMLElement;

  constructor() {
    this.root = document.createElement("section");
    this.root.className = "devmode-diff";
    this.root.hidden = true;

    this.headings = document.createElement("div");
    this.headings.className = "devmode-diff-headings";
    const base = document.createElement("span");
    base.textContent = t("Working Base");
    const local = document.createElement("span");
    local.textContent = t("Local Changes");
    this.headings.append(base, local);

    this.editorHost = document.createElement("div");
    this.editorHost.className = "devmode-diff-editor";

    this.notice = document.createElement("div");
    this.notice.className = "devmode-diff-notice";
    this.notice.setAttribute("role", "status");
    this.notice.hidden = true;

    this.root.append(this.headings, this.editorHost, this.notice);
  }

  setVisible(visible: boolean): void {
    this.root.hidden = !visible;
  }

  setLoading(loading: boolean): void {
    this.root.classList.toggle("is-loading", loading);
    this.setNotice(loading ? t("Loading working base…") : null);
  }

  setError(message: string): void {
    this.root.classList.remove("is-loading");
    this.setNotice(message, true);
  }

  clearNotice(): void {
    this.root.classList.remove("is-loading");
    this.setNotice(null);
  }

  private setNotice(message: string | null, error = false): void {
    const visible = message !== null;
    this.headings.hidden = visible;
    this.editorHost.hidden = visible;
    this.notice.hidden = !visible;
    this.notice.classList.toggle("is-error", error);
    this.notice.textContent = message ?? "";
  }
}
