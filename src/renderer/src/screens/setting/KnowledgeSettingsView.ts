import { ChevronLeft, ChevronRight, FileInput, FolderOpen } from "lucide";
import { colorIconSources } from "../../../../shared/icons/colorIcons.js";
import { isKnowledgeTextFile, KNOWLEDGE_PERSONAL_CATEGORY } from "../../../../knowledge/limits.js";
import { t } from "../../../../i18n/t.js";
import { createLucideIcon } from "../../ui/originalIcons.js";
import { renderMarkdownText } from "../conversation/renderMarkdownText.js";
import "./knowledgeSettings.css";

export type KnowledgeDocumentState = {
  summary: KnowledgeDocSummaryView;
  detail: KnowledgeDocDetailView | null;
  loading: boolean;
};

export type KnowledgeLocation = {
  folderId: string | null;
  documentId: string | null;
  selectedId: string | null;
};

export type KnowledgeViewState = {
  snapshot: KnowledgeListSnapshotView | null;
  location: KnowledgeLocation;
  document: KnowledgeDocumentState | null;
  canGoBack: boolean;
  canGoForward: boolean;
  busy: boolean;
};

type KnowledgeFolder = KnowledgeListSnapshotView["categories"][number];

const BUILTIN_FOLDER_IDS = new Set([
  "coco", "computer-use", "development", "fsm-graph", "plan-mode", "subagents", "tools-management", "unreal-editor",
]);

type KnowledgeActions = {
  navigate: (folderId: string | null, documentId?: string) => void;
  history: (step: -1 | 1) => void;
  select: (id: string | null) => void;
  importFiles: (folderId: string, files: File[]) => void;
  revert: (id: string) => void;
};

function element<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag, className: string, text = "",
): HTMLElementTagNameMap[Tag] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(className: string, text = ""): HTMLButtonElement {
  const node = element("button", className, text);
  node.type = "button";
  return node;
}

export function knowledgeFolderLabel(folderId: string, snapshot: KnowledgeListSnapshotView | null): string {
  if (folderId === KNOWLEDGE_PERSONAL_CATEGORY) return t("My Documents");
  const title = snapshot?.categories.find((folder) => folder.id === folderId)?.title ?? folderId;
  return BUILTIN_FOLDER_IDS.has(folderId) ? t(title) : title;
}

function documentFileName(doc: KnowledgeDocSummaryView): string {
  return doc.fileName ?? doc.title + ".md";
}

const SOURCE_LABEL: Record<KnowledgeSourceView, string> = {
  builtin: "Built-in",
  user: "Custom",
  override: "Edited",
};

export class KnowledgeSettingsView {
  private readonly backward = button("knowledge-nav-button");
  private readonly forward = button("knowledge-nav-button");
  private readonly path = element("nav", "knowledge-explorer-path");
  private readonly grid = element("div", "knowledge-explorer-grid");
  private readonly importButton = button("setting-btn knowledge-import");
  private readonly picker = element("input", "knowledge-import-picker");
  private readonly footer = element("div", "knowledge-explorer-footer");
  private readonly hint = element("span", "knowledge-explorer-hint");
  private readonly count = element("span", "knowledge-explorer-count");
  private readonly tiles = new Map<string, HTMLButtonElement>();
  private readonly reader = element("section", "knowledge-document-view");
  private readonly title = element("h2", "knowledge-document-title");
  private readonly source = element("span", "knowledge-document-source");
  private readonly documentBody = element("div", "setting-card-body knowledge-document-body");
  private readonly documentText = element("div", "md-blocks knowledge-document-text");
  private readonly revert = button("setting-btn knowledge-document-revert", t("Revert to built-in"));
  private state: KnowledgeViewState | null = null;
  private pathKey = "";
  private displayedDocument: string | null = null;
  private displayedBody: string | undefined;
  private displayedLoading = false;
  private listScroll = 0;
  private dropTarget: HTMLElement | null = null;
  private pickerDestination = KNOWLEDGE_PERSONAL_CATEGORY;
  private actions?: KnowledgeActions;

  constructor(private readonly parts: { card: HTMLElement; header: HTMLElement; body: HTMLElement; status: HTMLElement }) {
    parts.card.classList.add("setting-knowledge-card");
    parts.body.classList.add("setting-knowledge-browser");
    parts.card.style.setProperty("--knowledge-folder-source", `url("${colorIconSources.tools.filesystem}")`);

    this.importButton.append(createLucideIcon(FileInput, { size: 16 }), t("Import documents"));
    this.importButton.disabled = true;
    this.importButton.addEventListener("click", () => {
      this.pickerDestination = this.destination();
      this.picker.click();
    });
    this.picker.type = "file";
    this.picker.accept = ".md,.markdown,.txt";
    this.picker.multiple = true;
    this.picker.hidden = true;
    this.picker.setAttribute("aria-label", t("Choose documents"));
    this.picker.addEventListener("change", () => {
      this.actions?.importFiles(this.pickerDestination, Array.from(this.picker.files ?? []));
      this.picker.value = "";
    });
    parts.header.append(this.importButton, this.picker);

    this.backward.title = t("Back");
    this.forward.title = t("Forward");
    this.backward.setAttribute("aria-label", this.backward.title);
    this.forward.setAttribute("aria-label", this.forward.title);
    this.backward.append(createLucideIcon(ChevronLeft, { size: 16 }));
    this.forward.append(createLucideIcon(ChevronRight, { size: 16 }));
    this.backward.addEventListener("click", () => this.actions?.history(-1));
    this.forward.addEventListener("click", () => this.actions?.history(1));
    this.path.setAttribute("aria-label", t("Location"));
    const navigation = element("div", "knowledge-explorer-navigation");
    navigation.append(this.backward, this.forward);
    const toolbar = element("div", "knowledge-explorer-toolbar");
    toolbar.append(navigation, this.path);

    this.grid.setAttribute("role", "group");
    this.grid.setAttribute("aria-label", t("Knowledge files and folders"));
    this.grid.addEventListener("click", (event) => {
      if (event.target === this.grid) this.actions?.select(null);
    });
    this.grid.addEventListener("keydown", (event) => this.handleArrow(event));

    this.reader.hidden = true;
    this.title.id = "setting-knowledge-document-title";
    this.title.tabIndex = -1;
    this.reader.setAttribute("aria-labelledby", this.title.id);
    this.documentBody.tabIndex = 0;
    this.documentBody.setAttribute("role", "region");
    this.documentBody.setAttribute("aria-label", t("Document content"));
    this.documentBody.append(this.documentText);
    this.revert.hidden = true;
    this.revert.addEventListener("click", () => {
      if (this.displayedDocument) this.actions?.revert(this.displayedDocument);
    });
    const identity = element("div", "knowledge-document-heading");
    identity.append(this.title, this.source);
    const readerToolbar = element("header", "setting-card-header knowledge-document-toolbar");
    readerToolbar.append(identity, this.revert);
    this.reader.append(readerToolbar, this.documentBody);

    parts.status.setAttribute("role", "status");
    this.footer.append(this.hint, parts.status, this.count);
    parts.body.append(toolbar, this.grid, this.reader, this.footer);
    parts.card.addEventListener("dragover", (event) => this.handleDragOver(event));
    parts.card.addEventListener("dragleave", (event) => {
      if (!(event.relatedTarget instanceof Node) || !parts.card.contains(event.relatedTarget)) this.setDropTarget(null);
    });
    parts.card.addEventListener("drop", (event) => {
      if (!event.dataTransfer?.files.length) return;
      event.preventDefault();
      const target = this.findDropTarget(event);
      this.setDropTarget(null);
      if (target?.dataset.dropFolder) this.actions?.importFiles(target.dataset.dropFolder, Array.from(event.dataTransfer.files));
    });
  }

  bind(actions: KnowledgeActions): void {
    this.actions = actions;
  }

  render(state: KnowledgeViewState): void {
    const previous = this.state;
    const wasReading = this.displayedDocument !== null;
    const active = document.activeElement;
    const focusedTile = active instanceof HTMLElement && this.grid.contains(active);
    const focusedPath = active instanceof HTMLElement && this.path.contains(active);
    const folderChanged = previous?.location.folderId !== state.location.folderId;
    const gridChanged = folderChanged || previous?.snapshot !== state.snapshot;
    if (folderChanged) this.listScroll = 0;
    else if (!wasReading && state.document) this.listScroll = this.grid.scrollTop;
    this.state = state;

    this.backward.disabled = !state.canGoBack;
    this.forward.disabled = !state.canGoForward;
    this.importButton.disabled = state.busy || !state.snapshot;
    if (state.busy) this.setDropTarget(null);
    this.renderPath(state);
    if (gridChanged) this.renderGrid(state);
    this.updateSelection();

    this.parts.card.classList.toggle("is-reading", state.document !== null);
    this.grid.hidden = !!state.document;
    this.reader.hidden = !state.document;
    if (state.document) {
      this.showDocument(state.document, state.busy);
    } else {
      this.displayedDocument = null;
      this.count.textContent = state.location.selectedId && this.tiles.has(state.location.selectedId)
        ? t("1 of {count} selected", { count: this.tiles.size })
        : t(this.tiles.size === 1 ? "{count} item" : "{count} items", { count: this.tiles.size });
      if (wasReading || folderChanged) this.grid.scrollTop = this.listScroll;
      const disabledNavigation = (active === this.backward && this.backward.disabled) || (active === this.forward && this.forward.disabled);
      if (wasReading || (focusedPath && !active?.isConnected) || (focusedTile && gridChanged) || disabledNavigation) {
        const selected = state.location.selectedId ? this.tiles.get(state.location.selectedId) : null;
        (selected ?? this.tiles.values().next().value ?? this.importButton).focus({ preventScroll: true });
      }
    }
    this.refreshHint();
  }

  setStatus(message: string | null, kind: "ok" | "error" | "info" = "info"): void {
    this.parts.status.textContent = message ?? "";
    this.parts.status.hidden = !message;
    this.parts.status.classList.toggle("is-ok", !!message && kind === "ok");
    this.parts.status.classList.toggle("is-error", !!message && kind === "error");
    this.refreshHint();
  }

  private destination(): string {
    return this.state?.location.folderId ?? KNOWLEDGE_PERSONAL_CATEGORY;
  }

  private renderPath(state: KnowledgeViewState): void {
    const { folderId } = state.location;
    const doc = state.document?.summary;
    const folder = folderId ? knowledgeFolderLabel(folderId, state.snapshot) : "";
    const name = doc ? documentFileName(doc) : "";
    const key = JSON.stringify([folderId, folder, name]);
    if (key === this.pathKey) return;
    this.pathKey = key;
    const crumb = (label: string, id: string | null, isCurrent: boolean): HTMLElement => {
      if (isCurrent) {
        const current = element("span", "knowledge-path-current", label);
        current.setAttribute("aria-current", "page");
        return current;
      }
      const link = button("knowledge-path-link", label);
      link.addEventListener("click", () => this.actions?.navigate(id));
      return link;
    };
    this.path.replaceChildren(crumb(t("Knowledge"), null, folderId === null));
    if (folderId) this.path.append(createLucideIcon(ChevronRight, { size: 12 }), crumb(folder, folderId, !doc));
    if (doc) this.path.append(createLucideIcon(ChevronRight, { size: 12 }), crumb(name, folderId, true));
  }

  private renderGrid(state: KnowledgeViewState): void {
    this.tiles.clear();
    this.grid.replaceChildren();
    this.grid.dataset.dropFolder = this.destination();
    if (!state.snapshot) {
      this.grid.append(element("div", "knowledge-explorer-empty", t("Loading…")));
      return;
    }
    const { folderId } = state.location;
    if (folderId) {
      const docs = state.snapshot.categories.find((folder) => folder.id === folderId)?.docs ?? [];
      for (const doc of docs) this.addDocumentTile(doc);
      if (!docs.length) {
        const empty = element("div", "knowledge-explorer-empty");
        empty.append(createLucideIcon(FolderOpen, { size: 32 }), t("This folder is empty."));
        this.grid.append(empty);
      }
    } else {
      const personal = state.snapshot.categories.find((folder) => folder.id === KNOWLEDGE_PERSONAL_CATEGORY);
      this.addFolderTile(personal ?? { id: KNOWLEDGE_PERSONAL_CATEGORY, title: "My Documents", description: "", docs: [] });
      for (const folder of state.snapshot.categories) {
        if (folder.id !== KNOWLEDGE_PERSONAL_CATEGORY) this.addFolderTile(folder);
      }
    }
  }

  private addFolderTile(folder: KnowledgeFolder): void {
    const name = knowledgeFolderLabel(folder.id, this.state?.snapshot ?? null);
    const icon = element("span", "knowledge-folder-art");
    icon.setAttribute("aria-hidden", "true");
    icon.dataset.folderState = folder.docs.length ? "populated" : "empty";
    const tile = this.addTile(folder.id, name, icon, () => this.actions?.navigate(folder.id));
    tile.dataset.dropFolder = folder.id;
    const files = folder.docs.length;
    tile.title = `${name} · ${t(files === 1 ? "{count} file" : "{count} files", { count: files })}`;
  }

  private addDocumentTile(doc: KnowledgeDocSummaryView): void {
    const name = documentFileName(doc);
    const icon = element("span", "knowledge-file-art");
    icon.setAttribute("aria-hidden", "true");
    icon.dataset.format = isKnowledgeTextFile(name) ? "txt" : "md";
    icon.append(element("span", "knowledge-file-page"), element("span", "knowledge-file-mark", icon.dataset.format.toUpperCase()));
    const tile = this.addTile(doc.id, name, icon, () => this.actions?.navigate(doc.category, doc.id));
    tile.title = `${name} · ${this.sourceLabel(doc)}`;
  }

  private addTile(id: string, name: string, art: HTMLElement, open: () => void): HTMLButtonElement {
    const tile = button("knowledge-explorer-tile");
    const icon = element("span", "knowledge-tile-icon");
    icon.append(art);
    tile.append(icon, element("span", "knowledge-tile-name", name));
    tile.dataset.id = id;
    tile.addEventListener("click", (event) => {
      this.actions?.select(id);
      if (event.detail === 0 || (event as PointerEvent).pointerType === "touch") open();
    });
    tile.addEventListener("dblclick", open);
    this.tiles.set(id, tile);
    this.grid.append(tile);
    return tile;
  }

  private updateSelection(): void {
    for (const [id, tile] of this.tiles) tile.setAttribute("aria-pressed", String(id === this.state?.location.selectedId));
  }

  private handleArrow(event: KeyboardEvent): void {
    const active = event.target;
    if (!(active instanceof HTMLElement) || !active.dataset.id) return;
    const tiles = [...this.tiles.values()];
    const columns = tiles.filter((tile) => tile.offsetTop === tiles[0]?.offsetTop).length;
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
    const offset = offsets[event.key];
    if (offset === undefined) return;
    event.preventDefault();
    const next = tiles[tiles.findIndex((tile) => tile === active) + offset];
    if (!next) return;
    this.actions?.select(next.dataset.id ?? null);
    next.focus();
  }

  private findDropTarget(event: DragEvent): HTMLElement | null {
    if (this.state?.busy || !this.state?.snapshot || this.grid.hidden || !(event.target instanceof Element)) return null;
    return this.grid.contains(event.target) ? event.target.closest<HTMLElement>("[data-drop-folder]") : null;
  }

  private handleDragOver(event: DragEvent): void {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    const target = this.findDropTarget(event);
    event.dataTransfer.dropEffect = target ? "copy" : "none";
    this.setDropTarget(target);
  }

  private setDropTarget(target: HTMLElement | null): void {
    if (target === this.dropTarget) return;
    this.dropTarget?.classList.remove("is-drop-target");
    this.dropTarget = target;
    this.dropTarget?.classList.add("is-drop-target");
    this.refreshHint();
  }

  private refreshHint(): void {
    const destination = this.dropTarget?.dataset.dropFolder;
    this.footer.classList.toggle("is-dragging", !!destination);
    this.hint.hidden = !destination && (!this.parts.status.hidden || !!this.state?.document);
    this.hint.textContent = destination
      ? t("Drop to add to {folder}", { folder: knowledgeFolderLabel(destination, this.state?.snapshot ?? null) })
      : t("Double-click to open. Drop Markdown or TXT files to import.");
  }

  private sourceLabel(doc: Pick<KnowledgeDocSummaryView, "source" | "stale">): string {
    return t(doc.stale ? "Update available" : SOURCE_LABEL[doc.source]);
  }

  private showDocument({ summary, detail, loading }: KnowledgeDocumentState, busy: boolean): void {
    const entering = this.displayedDocument !== summary.id;
    this.displayedDocument = summary.id;
    const filename = documentFileName(summary);
    this.title.textContent = filename;
    this.source.textContent = this.sourceLabel(detail ?? summary);
    this.source.classList.toggle("is-stale", (detail ?? summary).stale);
    this.count.textContent = "";
    const focusTitle = document.activeElement === this.revert && detail?.source !== "override";
    this.revert.hidden = detail?.source !== "override";
    this.revert.disabled = busy || loading;
    const content = detail?.body;
    if (entering || content !== this.displayedBody || (content === undefined && loading !== this.displayedLoading)) {
      this.displayedBody = content;
      this.displayedLoading = loading;
      if (content === undefined) {
        this.documentText.replaceChildren(element("p", "setting-field-hint", t(loading ? "Loading…" : "Document unavailable.")));
      } else if (isKnowledgeTextFile(filename)) {
        this.documentText.replaceChildren(element("pre", "knowledge-plain-text", content));
      } else {
        renderMarkdownText(content, this.documentText);
      }
    }
    if (entering) this.documentBody.scrollTop = 0;
    if (entering || focusTitle) this.title.focus({ preventScroll: true });
  }
}
