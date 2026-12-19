import { Code2, ExternalLink, FolderOpen, List } from "lucide";
import { createLucideIcon } from "../../ui/originalIcons.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import { t } from "../../../../i18n/t.js";

export type FileReaderOutlineEntry = {
  id: string;
  text: string;
  depth: 1 | 2 | 3;
};

export type FileReaderViewMode = "rendered" | "source" | "code" | "pdf" | "image";

export class FileReaderView {
  readonly root: HTMLElement;
  readonly outlineButton: HTMLButtonElement;
  readonly sourceButton: HTMLButtonElement;
  readonly revealButton: HTMLButtonElement;
  readonly openButton: HTMLButtonElement;
  readonly outlineNav: HTMLElement;
  readonly docPane: HTMLElement;
  readonly codePane: HTMLElement;
  readonly mediaPane: HTMLElement;
  private readonly nameEl: HTMLElement;
  private readonly pathEl: HTMLElement;
  private readonly docHost: HTMLElement;
  private readonly codeHost: HTMLElement;
  private readonly mediaHost: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly infoEl: HTMLElement;
  private readonly titlebarEl: HTMLElement;

  constructor(input: { revealLabel: string }) {
    this.root = document.createElement("div");
    this.root.className = "file-reader";
    this.root.setAttribute("role", "main");

    this.titlebarEl = document.createElement("div");
    this.titlebarEl.className = "file-reader-titlebar";

    const docId = document.createElement("div");
    docId.className = "file-reader-doc-id";
    this.nameEl = document.createElement("span");
    this.nameEl.className = "file-reader-name";
    this.pathEl = document.createElement("span");
    this.pathEl.className = "file-reader-path";
    docId.append(this.nameEl, this.pathEl);

    const actions = document.createElement("div");
    actions.className = "file-reader-actions";

    this.outlineButton = document.createElement("button");
    this.outlineButton.type = "button";
    this.outlineButton.className = "file-reader-btn is-on";
    this.outlineButton.title = t("Outline");
    this.outlineButton.append(
      createLucideIcon(List, { size: 14 }),
      document.createTextNode(t("Outline")),
    );

    this.sourceButton = document.createElement("button");
    this.sourceButton.type = "button";
    this.sourceButton.className = "file-reader-btn";
    this.sourceButton.title = t("Toggle rendered / source view");
    this.sourceButton.append(
      createLucideIcon(Code2, { size: 14 }),
      document.createTextNode(t("Source")),
    );

    this.revealButton = document.createElement("button");
    this.revealButton.type = "button";
    this.revealButton.className = "file-reader-btn";
    this.revealButton.title = input.revealLabel;
    this.revealButton.append(
      createLucideIcon(FolderOpen, { size: 14 }),
      document.createTextNode(input.revealLabel),
    );

    this.openButton = document.createElement("button");
    this.openButton.type = "button";
    this.openButton.className = "file-reader-btn";
    this.openButton.title = t("Open with default app");
    this.openButton.append(
      createLucideIcon(ExternalLink, { size: 14 }),
      document.createTextNode(t("Open")),
    );

    actions.append(
      this.outlineButton,
      this.sourceButton,
      this.revealButton,
      this.openButton,
    );
    this.titlebarEl.append(docId, actions);

    const body = document.createElement("div");
    body.className = "file-reader-body";

    const outline = document.createElement("nav");
    outline.className = "file-reader-outline";
    const outlineTitle = document.createElement("div");
    outlineTitle.className = "file-reader-outline-title";
    outlineTitle.textContent = t("Outline");
    this.outlineNav = document.createElement("div");
    this.outlineNav.className = "file-reader-outline-nav";
    outline.append(outlineTitle, this.outlineNav);

    this.docPane = document.createElement("div");
    this.docPane.className = "file-reader-pane file-reader-pane-rendered";
    const page = document.createElement("article");
    page.className = "file-reader-doc";
    this.docHost = document.createElement("div");
    this.docHost.className = "md-blocks file-reader-doc-body";
    page.append(this.docHost);
    this.docPane.append(page);

    this.codePane = document.createElement("div");
    this.codePane.className = "file-reader-pane file-reader-pane-code";
    this.codePane.hidden = true;
    this.codeHost = document.createElement("div");
    this.codeHost.className = "file-reader-code";
    this.codePane.append(this.codeHost);

    this.mediaPane = document.createElement("div");
    this.mediaPane.className = "file-reader-pane file-reader-pane-media";
    this.mediaPane.hidden = true;
    this.mediaHost = document.createElement("div");
    this.mediaHost.className = "file-reader-media";
    this.mediaPane.append(this.mediaHost);

    body.append(outline, this.docPane, this.codePane, this.mediaPane);

    const foot = document.createElement("div");
    foot.className = "file-reader-foot";
    this.statusEl = document.createElement("span");
    this.statusEl.className = "file-reader-status";
    this.infoEl = document.createElement("span");
    this.infoEl.className = "file-reader-info";
    this.infoEl.textContent = t("No document");
    foot.append(this.statusEl, this.infoEl);

    this.root.append(this.titlebarEl, body, foot);
    this.setStatus("rendered");
  }

  mountWindowsChrome(brand: HTMLElement, captionGroup: HTMLElement): void {
    brand.classList.add("file-reader-brand");
    this.titlebarEl.prepend(brand);
    this.titlebarEl.append(captionGroup);
  }

  setDocumentMeta(name: string, path: string): void {
    this.nameEl.textContent = name;
    this.pathEl.textContent = path;
    this.pathEl.title = path;
  }

  getDocHost(): HTMLElement {
    return this.docHost;
  }

  getCodeHost(): HTMLElement {
    return this.codeHost;
  }

  getMediaHost(): HTMLElement {
    return this.mediaHost;
  }

  setMarkdownControlsVisible(visible: boolean): void {
    this.outlineButton.hidden = !visible;
    this.sourceButton.hidden = !visible;
  }

  setStatus(mode: FileReaderViewMode): void {
    this.statusEl.replaceChildren();
    const label =
      mode === "rendered"
        ? "View · Rendered"
        : mode === "source"
          ? "View · Source"
          : mode === "code"
            ? "View · Code"
            : mode === "pdf"
              ? "View · PDF"
              : "View · Image";
    if (mode === "rendered" || mode === "code") {
      const dot = document.createElement("span");
      dot.className = "file-reader-status-dot";
      this.statusEl.append(dot);
    }
    this.statusEl.append(document.createTextNode(label));
  }

  setInfo(text: string): void {
    this.infoEl.textContent = text;
  }

  setOutline(entries: FileReaderOutlineEntry[]): void {
    reconcileKeyedChildren(this.outlineNav, entries, {
      key: (entry) => entry.id,
      signature: (entry) => `${entry.depth}|${entry.text}`,
      create: (entry) => {
        const link = document.createElement("a");
        link.className = `file-reader-outline-link l${entry.depth}`;
        link.href = `#${entry.id}`;
        link.textContent = entry.text;
        link.title = entry.text;
        link.addEventListener("click", (event) => {
          event.preventDefault();
          const target = document.getElementById(entry.id);
          target?.scrollIntoView({ behavior: "smooth", block: "start" });
        });
        return link;
      },
      update: (link, entry) => {
        link.className = `file-reader-outline-link l${entry.depth}`;
        link.textContent = entry.text;
        link.title = entry.text;
      },
      empty: {
        key: "no-headings",
        create: () => {
          const empty = document.createElement("div");
          empty.className = "file-reader-outline-empty";
          empty.textContent = t("No headings");
          return empty;
        },
      },
    });
  }

  setOutlineVisible(visible: boolean): void {
    const outline = this.outlineNav.closest<HTMLElement>(".file-reader-outline");
    if (outline) outline.hidden = !visible;
    this.outlineButton.classList.toggle("is-on", visible);
  }

  showPane(pane: "doc" | "code" | "media"): void {
    this.docPane.hidden = pane !== "doc";
    this.codePane.hidden = pane !== "code";
    this.mediaPane.hidden = pane !== "media";
  }

  setSourceMode(source: boolean): void {
    this.docPane.hidden = source;
    this.codePane.hidden = !source;
    this.mediaPane.hidden = true;
    this.sourceButton.classList.toggle("is-on", source);
    this.setStatus(source ? "source" : "rendered");
  }

  showPlaceholder(message: string): void {
    this.docHost.replaceChildren();
    const empty = document.createElement("p");
    empty.className = "file-reader-placeholder";
    empty.textContent = message;
    this.docHost.append(empty);
    this.docPane.hidden = false;
    this.codePane.hidden = true;
    this.mediaPane.hidden = true;
  }
}
