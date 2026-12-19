import {
  isKnowledgeImportFile,
  KNOWLEDGE_BODY_MAX_CHARS,
  KNOWLEDGE_IMPORT_MAX_BYTES,
  KNOWLEDGE_PERSONAL_CATEGORY,
} from "../../../../knowledge/limits.js";
import type { KnowledgeImportFailure, KnowledgeImportRequest } from "../../../../knowledge/types.js";
import { t } from "../../../../i18n/t.js";
import { showConfirm } from "../../ui/messageDialogs.js";
import {
  knowledgeFolderLabel,
  type KnowledgeDocumentState,
  type KnowledgeLocation,
  type KnowledgeSettingsView,
} from "./KnowledgeSettingsView.js";

type KnowledgeBridge = Pick<NonNullable<Window["jellybot"]>, "listKnowledge" | "readKnowledge" | "revertKnowledge" | "importKnowledge">;
type ImportFile = KnowledgeImportRequest["files"][number];

const rootLocation = (): KnowledgeLocation => ({ folderId: null, documentId: null, selectedId: null });

const IMPORT_MESSAGES: Record<KnowledgeImportFailure["reason"], string> = {
  unsupported: "Choose a Markdown or TXT document.",
  empty: "The document is empty.",
  too_large: "The document exceeds the {limit}-character limit.",
  invalid_text: "The document could not be decoded as text.",
  read_failed: "The file could not be read.",
  save_failed: "The document could not be saved.",
};

async function readImportFile(file: File): Promise<ImportFile | KnowledgeImportFailure> {
  const name = file.name;
  if (!isKnowledgeImportFile(name)) return { name, reason: "unsupported" };
  if (file.size > KNOWLEDGE_IMPORT_MAX_BYTES) return { name, reason: "too_large" };
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return { name, reason: "read_failed" };
  }
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
    : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  try {
    return { name, content: new TextDecoder(encoding, { fatal: true }).decode(bytes) };
  } catch {
    return { name, reason: "invalid_text" };
  }
}

export class KnowledgeSettingsController {
  private snapshot: KnowledgeListSnapshotView | null = null;
  private readonly history = [rootLocation()];
  private historyIndex = 0;
  private document: KnowledgeDocumentState | null = null;
  private busy = false;
  private disposed = false;
  private snapshotRequest = 0;
  private documentRequest = 0;

  constructor(
    private readonly view: KnowledgeSettingsView,
    private readonly bridge: () => KnowledgeBridge | undefined = () => window.jellybot,
    private readonly confirm: (message: string) => Promise<boolean> = (message) =>
      showConfirm(message, { title: t("Revert to built-in"), confirmLabel: t("Revert"), destructive: true }),
  ) {
    view.bind({
      navigate: (folderId, documentId) => this.navigate(folderId, documentId),
      history: (step) => this.moveHistory(step),
      select: (id) => this.select(id),
      importFiles: (folder, files) => void this.importFiles(folder, files),
      revert: (id) => void this.revert(id),
    });
    this.render();
  }

  async refresh(): Promise<void> {
    const bridge = this.bridge();
    if (this.disposed || !bridge || typeof bridge.listKnowledge !== "function") return;
    const request = ++this.snapshotRequest;
    try {
      const snapshot = await bridge.listKnowledge();
      if (this.disposed || request !== this.snapshotRequest) return;
      this.setSnapshot(snapshot);
      if (this.document) await this.loadDocument(this.document, bridge);
      else this.render();
    } catch (error) {
      if (!this.disposed && request === this.snapshotRequest) this.view.setStatus(this.message(error), "error");
    }
  }

  destroy(): void {
    this.disposed = true;
  }

  private get location(): KnowledgeLocation {
    return this.history[this.historyIndex]!;
  }

  private render(): void {
    this.view.render({
      snapshot: this.snapshot,
      location: this.location,
      document: this.document,
      canGoBack: this.historyIndex > 0,
      canGoForward: this.historyIndex < this.history.length - 1,
      busy: this.busy,
    });
  }

  private folderExists(id: string): boolean {
    return id === KNOWLEDGE_PERSONAL_CATEGORY || !!this.snapshot?.categories.some((folder) => folder.id === id);
  }

  private summaryFor(location: KnowledgeLocation): KnowledgeDocSummaryView | undefined {
    return this.snapshot?.categories.find((folder) => folder.id === location.folderId)
      ?.docs.find((doc) => doc.id === location.documentId);
  }

  private reconcileLocation(): KnowledgeDocSummaryView | undefined {
    const location = this.location;
    if (location.folderId && !this.folderExists(location.folderId)) {
      this.history[this.historyIndex] = rootLocation();
      return undefined;
    }
    const summary = location.documentId ? this.summaryFor(location) : undefined;
    if (!summary && location.documentId) {
      this.history[this.historyIndex] = { ...location, documentId: null };
    }
    return summary;
  }

  private setSnapshot(snapshot: KnowledgeListSnapshotView): void {
    this.snapshot = snapshot;
    const summary = this.reconcileLocation();
    if (!summary) this.document = null;
    else if (this.document) this.document.summary = summary;
  }

  private select(id: string | null): void {
    this.history[this.historyIndex] = { ...this.location, selectedId: id };
    this.render();
  }

  private navigate(folderId: string | null, documentId: string | null = null): void {
    if (folderId === this.location.folderId && documentId === this.location.documentId) return;
    this.history.splice(this.historyIndex + 1, this.history.length, { folderId, documentId, selectedId: null });
    this.historyIndex++;
    this.openLocation();
  }

  private moveHistory(step: -1 | 1): void {
    const index = this.historyIndex + step;
    if (index < 0 || index >= this.history.length) return;
    this.historyIndex = index;
    this.openLocation();
  }

  private openLocation(): void {
    this.view.setStatus(null);
    const bridge = this.bridge();
    const summary = this.reconcileLocation();
    if (summary && bridge) {
      const selection = { summary, detail: null, loading: true };
      this.document = selection;
      void this.loadDocument(selection, bridge);
    } else {
      this.document = null;
      this.render();
    }
  }

  private async loadDocument(selection: KnowledgeDocumentState, bridge: KnowledgeBridge): Promise<boolean> {
    const request = ++this.documentRequest;
    const isCurrent = () => !this.disposed && this.document === selection && request === this.documentRequest;
    selection.loading = true;
    this.render();
    try {
      const detail = await bridge.readKnowledge({ id: selection.summary.id });
      if (!isCurrent()) return false;
      selection.detail = detail;
      return detail !== null;
    } catch (error) {
      if (isCurrent()) this.view.setStatus(this.message(error), "error");
      return false;
    } finally {
      if (isCurrent()) {
        selection.loading = false;
        this.render();
      }
    }
  }

  private async importFiles(folder: string, files: File[]): Promise<void> {
    if (this.disposed || this.busy || !files.length || !this.folderExists(folder)) return;
    const bridge = this.bridge();
    if (!bridge || typeof bridge.importKnowledge !== "function") {
      this.view.setStatus(t("Restart the app to enable document import."), "error");
      return;
    }
    this.busy = true;
    this.view.setStatus(t("Importing documents…"));
    this.render();
    try {
      const readable: ImportFile[] = [];
      const failures: KnowledgeImportFailure[] = [];
      for (const file of files) {
        const result = await readImportFile(file);
        if (this.disposed) return;
        if ("reason" in result) failures.push(result);
        else readable.push(result);
      }
      const messages: string[] = [];
      if (readable.length) {
        const result = await bridge.importKnowledge({ category: folder, files: readable });
        if (this.disposed) return;
        this.snapshotRequest++;
        this.setSnapshot(result.snapshot);
        failures.push(...result.failed);
        if (result.imported.length) {
          this.navigate(folder);
          this.select(result.imported.at(-1)!);
          const quantity = result.imported.length;
          messages.push(t(quantity === 1 ? "Added {count} document to {folder}." : "Added {count} documents to {folder}.", {
            count: quantity,
            folder: knowledgeFolderLabel(folder, this.snapshot),
          }));
        }
      }
      for (const failure of failures) {
        messages.push(t("{name} — {reason}", {
          name: failure.name,
          reason: t(IMPORT_MESSAGES[failure.reason], { limit: KNOWLEDGE_BODY_MAX_CHARS }),
        }));
      }
      this.view.setStatus(messages.join(" "), failures.length ? "error" : "ok");
    } catch (error) {
      if (!this.disposed) {
        console.warn("[knowledge] import failed", error);
        this.view.setStatus(t("Could not import documents."), "error");
      }
    } finally {
      if (!this.disposed) {
        this.busy = false;
        this.render();
      }
    }
  }

  private async revert(id: string): Promise<void> {
    const bridge = this.bridge();
    const selection = this.document;
    if (this.disposed || !bridge || this.busy || selection?.detail?.source !== "override" || selection.summary.id !== id || selection.loading) return;
    this.busy = true;
    this.render();
    try {
      const confirmed = await this.confirm(t("Discard your edits to “{name}”?", { name: selection.detail.title }));
      if (!confirmed || this.disposed || this.document !== selection) return;
      this.view.setStatus(null);
      const snapshot = await bridge.revertKnowledge({ id });
      if (this.disposed) return;
      this.snapshotRequest++;
      this.setSnapshot(snapshot);
      const current = this.document;
      if (current?.summary.id === id) {
        current.detail = null;
        if (await this.loadDocument(current, bridge)) this.view.setStatus(t("Restored to built-in."), "ok");
      }
    } catch (error) {
      if (!this.disposed) this.view.setStatus(this.message(error), "error");
    } finally {
      if (!this.disposed) {
        this.busy = false;
        this.render();
      }
    }
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
