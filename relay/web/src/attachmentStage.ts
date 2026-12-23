import type { ComposerAttachmentItem } from "./composerControls.js";
import type { RemoteAttachmentDraft } from "./types.js";

export const REMOTE_UPLOAD_MAX_BYTES = 8 * 1024 * 1024;

interface PendingUpload {
  promise: Promise<void>;
  resolve: () => void;
}

export interface AttachmentStageStore {
  drafts: RemoteAttachmentDraft[];
  chips: Map<string, ComposerAttachmentItem>;
  pending: Map<string, PendingUpload>;
  cancelled: Set<string>;
  seq: number;
  onSync: (() => void) | null;
}

export interface AttachmentStageView {
  setItems(items: readonly ComposerAttachmentItem[]): void;
}

export type AttachmentUploader = (payload: {
  name: string;
  mimeType: string;
  contentBase64: string;
}) => Promise<RemoteAttachmentDraft>;

export type PrepareAttachmentsResult =
  | { ok: true; attachments: RemoteAttachmentDraft[] }
  | { ok: false; error: string };

export interface AttachmentStageHandle {
  readonly store: AttachmentStageStore;
  addFiles(files: readonly File[]): void;
  remove(id: string): void;
  prepareForSend(isStillActive?: () => boolean): Promise<PrepareAttachmentsResult | null>;
  take(): RemoteAttachmentDraft[];
  restore(restored: readonly RemoteAttachmentDraft[]): void;
  clear(): void;
  sync(): void;
}

export function createAttachmentStageStore(): AttachmentStageStore {
  return {
    drafts: [],
    chips: new Map(),
    pending: new Map(),
    cancelled: new Set(),
    seq: 0,
    onSync: null,
  };
}

export function detachAttachmentStageStore(store: AttachmentStageStore): AttachmentStageStore {
  store.onSync = null;
  for (const id of [...store.pending.keys()]) {
    store.cancelled.add(id);
    const entry = store.pending.get(id);
    store.pending.delete(id);
    entry?.resolve();
  }
  return createAttachmentStageStore();
}

export function hasStageContent(store: AttachmentStageStore): boolean {
  return store.drafts.length > 0 || store.pending.size > 0;
}

export function hasStageItems(store: AttachmentStageStore): boolean {
  return store.drafts.length > 0 || store.chips.size > 0;
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("failed to read file"));
    reader.readAsDataURL(file);
  });
}

function guessKind(file: File): string {
  return file.type.startsWith("image/") ? "image" : "file";
}

function formatUploadFailureMessage(errors: readonly string[]): string {
  if (errors.length === 1) {
    return `Attachment upload failed: ${errors[0]}. Remove it to send without it.`;
  }
  return `${errors.length} attachments failed to upload (${errors[0]}). Remove failed items to send without them.`;
}

export function bindAttachmentStage(options: {
  store: AttachmentStageStore;
  view: AttachmentStageView;
  upload: AttachmentUploader;
  readBase64?: (file: File) => Promise<string>;
  maxBytes?: number;
  onChange?: () => void;
}): AttachmentStageHandle {
  const {
    store,
    view,
    upload,
    readBase64 = fileToBase64,
    maxBytes = REMOTE_UPLOAD_MAX_BYTES,
    onChange,
  } = options;

  const notify = (): void => {
    store.onSync?.();
  };

  const sync = (): void => {
    view.setItems([
      ...store.chips.values(),
      ...store.drafts.map((d) => ({ id: d.path, name: d.name, kind: d.kind })),
    ]);
    onChange?.();
  };

  store.onSync = sync;

  function addFiles(files: readonly File[]): void {
    const queue: Array<{ id: string; file: File; kind: string; resolve: () => void }> = [];
    for (const file of files) {
      const kind = guessKind(file);
      store.seq += 1;
      if (file.size > maxBytes) {
        const errId = `err:${store.seq}:${file.name}`;
        store.chips.set(errId, {
          id: errId,
          name: `${file.name} — over 8 MB`,
          kind,
          error: `${file.name} exceeds the 8 MB remote upload limit`,
        });
        continue;
      }
      const id = `up:${store.seq}`;
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      store.chips.set(id, { id, name: file.name, kind, uploading: true });
      store.pending.set(id, { promise, resolve });
      store.cancelled.delete(id);
      queue.push({ id, file, kind, resolve });
    }
    notify();
    if (queue.length === 0) return;

    void (async () => {
      for (const entry of queue) {
        if (store.cancelled.has(entry.id)) {
          store.chips.delete(entry.id);
          store.pending.delete(entry.id);
          entry.resolve();
          notify();
          continue;
        }
        try {
          const contentBase64 = await readBase64(entry.file);
          if (store.cancelled.has(entry.id)) {
            store.chips.delete(entry.id);
            continue;
          }
          const draft = await upload({
            name: entry.file.name,
            mimeType: entry.file.type || "application/octet-stream",
            contentBase64,
          });
          if (store.cancelled.has(entry.id)) {
            store.chips.delete(entry.id);
            const idx = store.drafts.findIndex((d) => d.path === draft.path);
            if (idx >= 0) store.drafts.splice(idx, 1);
          } else {
            store.chips.delete(entry.id);
            if (!store.drafts.some((d) => d.path === draft.path)) {
              store.drafts.push(draft);
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (!store.cancelled.has(entry.id)) {
            store.chips.set(entry.id, {
              id: entry.id,
              name: `${entry.file.name} — ${message}`,
              kind: entry.kind,
              error: `${entry.file.name}: ${message}`,
            });
          } else {
            store.chips.delete(entry.id);
          }
        } finally {
          store.pending.delete(entry.id);
          entry.resolve();
          notify();
        }
      }
    })();
  }

  function remove(id: string): void {
    store.cancelled.add(id);
    store.chips.delete(id);
    const pending = store.pending.get(id);
    store.pending.delete(id);
    pending?.resolve();
    const idx = store.drafts.findIndex((d) => d.path === id);
    if (idx >= 0) store.drafts.splice(idx, 1);
    notify();
  }

  function take(): RemoteAttachmentDraft[] {
    const out = [...store.drafts];
    store.drafts.length = 0;
    notify();
    return out;
  }

  async function prepareForSend(
    isStillActive?: () => boolean,
  ): Promise<PrepareAttachmentsResult | null> {
    while (store.pending.size > 0) {
      await Promise.all([...store.pending.values()].map((entry) => entry.promise));
      if (isStillActive && !isStillActive()) return null;
    }
    if (isStillActive && !isStillActive()) return null;
    const errors = [...store.chips.values()]
      .map((chip) => chip.error)
      .filter((error): error is string => typeof error === "string" && error.length > 0);
    if (errors.length > 0) {
      return { ok: false, error: formatUploadFailureMessage(errors) };
    }
    return { ok: true, attachments: take() };
  }

  function restore(restored: readonly RemoteAttachmentDraft[]): void {
    for (const draft of restored) {
      if (!store.drafts.some((d) => d.path === draft.path)) {
        store.drafts.push(draft);
      }
    }
    notify();
  }

  function clear(): void {
    for (const id of [...store.pending.keys()]) {
      store.cancelled.add(id);
      const pending = store.pending.get(id);
      store.pending.delete(id);
      pending?.resolve();
    }
    store.drafts.length = 0;
    store.chips.clear();
    notify();
  }

  return {
    store,
    addFiles,
    remove,
    prepareForSend,
    take,
    restore,
    clear,
    sync,
  };
}
