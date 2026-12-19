import { showAlert } from "../messageDialogs.js";
import type { TaskComposerView } from "./TaskComposerView.js";
import { t } from "../../../../i18n/t.js";

export type PendingAttachment = {
  id: string;
  path: string;
  name: string;
  kind: string;
  mimeType: string;
  sizeBytes?: number;
};

type PickMode = "images" | "files";

function dragHasFiles(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes("Files");
}

function collectClipboardFiles(clipboard: DataTransfer): File[] {
  const out: File[] = [];
  const items = clipboard.items;
  if (items && items.length > 0) {
    for (const item of Array.from(items)) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) out.push(file);
    }
  }
  if (out.length === 0 && clipboard.files && clipboard.files.length > 0) {
    out.push(...Array.from(clipboard.files));
  }
  return out;
}

export function bindComposerAttachments(input: {
  composer: TaskComposerView;
  syncSendEnabled: () => void;
}): {
  getAttachments: () => PendingAttachment[];
  restore: (drafts: PendingAttachment[]) => void;
  clear: () => void;
  destroy: () => void;
} {
  let items: PendingAttachment[] = [];
  let picking = false;
  let dragDepth = 0;
  let destroyed = false;

  const render = (): void => {
    input.composer.setAttachments(
      items.map((item) => ({
        id: item.id,
        path: item.path,
        name: item.name,
        kind: item.kind,
        ...(item.sizeBytes !== undefined
          ? { sizeBytes: item.sizeBytes }
          : {}),
      })),
    );
    input.syncSendEnabled();
  };

  const mergeDrafts = (
    drafts: Iterable<{
      path: string;
      name: string;
      kind: string;
      mimeType: string;
      sizeBytes?: number;
    }>,
  ): void => {
    const existing = new Set(items.map((item) => item.path));
    let added = false;
    for (const draft of drafts) {
      if (existing.has(draft.path)) continue;
      const next: PendingAttachment = {
        id: crypto.randomUUID(),
        path: draft.path,
        name: draft.name,
        kind: draft.kind,
        mimeType: draft.mimeType,
      };
      if (typeof draft.sizeBytes === "number") {
        next.sizeBytes = draft.sizeBytes;
      }
      items.push(next);
      existing.add(draft.path);
      added = true;
    }
    if (added) render();
  };

  const getBridge = (): Window["jellybot"] => window.jellybot;

  const pickFiles = async (mode: PickMode): Promise<void> => {
    if (picking) return;
    const bridge = getBridge();
    if (typeof bridge?.pickAttachmentFiles !== "function") {
      void showAlert(
        t("Restart the app to enable attachments (preload outdated)."),
        { title: t("Attachments") },
      );
      return;
    }
    picking = true;
    try {
      const picked = await bridge.pickAttachmentFiles(mode);
      if (destroyed || !picked.length) return;
      mergeDrafts(picked);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      void showAlert(message, { title: t("Attachments") });
    } finally {
      picking = false;
    }
  };

  const onImagesClick = (): void => {
    void pickFiles("images");
  };
  const onAttachmentsClick = (): void => {
    void pickFiles("files");
  };

  const onDragEnter = (event: DragEvent): void => {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    input.composer.setFileDragOver(true);
  };

  const onDragOver = (event: DragEvent): void => {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };

  const onDragLeave = (event: DragEvent): void => {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) input.composer.setFileDragOver(false);
  };

  const onDrop = (event: DragEvent): void => {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepth = 0;
    input.composer.setFileDragOver(false);

    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    const bridge = getBridge();
    if (
      typeof bridge?.attachmentPathForFile !== "function" ||
      typeof bridge.resolveAttachmentPaths !== "function"
    ) {
      void showAlert(
        t("Restart the app to enable attachments (preload outdated)."),
        { title: t("Attachments") },
      );
      return;
    }

    const paths = files
      .map((file) => bridge.attachmentPathForFile(file))
      .filter((path) => path.length > 0);
    if (paths.length === 0) return;

    void bridge
      .resolveAttachmentPaths(paths)
      .then((drafts) => {
        if (!destroyed) mergeDrafts(drafts);
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        void showAlert(message, { title: t("Attachments") });
      });
  };

  const onPaste = (event: ClipboardEvent): void => {
    if (input.composer.textarea.disabled) return;
    const clipboard = event.clipboardData;
    if (!clipboard) return;

    const bridge = getBridge();
    const files = collectClipboardFiles(clipboard);
    const diskPaths: string[] = [];
    const imageBlobs: File[] = [];
    for (const file of files) {
      const diskPath =
        typeof bridge?.attachmentPathForFile === "function"
          ? bridge.attachmentPathForFile(file)
          : "";
      if (diskPath) {
        diskPaths.push(diskPath);
      } else if (file.type.toLowerCase().startsWith("image/")) {
        imageBlobs.push(file);
      }
    }

    if (diskPaths.length > 0) {
      event.preventDefault();
      if (typeof bridge?.resolveAttachmentPaths !== "function") {
        void showAlert(
          t("Restart the app to enable attachments (preload outdated)."),
          { title: t("Attachments") },
        );
        return;
      }
      void bridge
        .resolveAttachmentPaths(diskPaths)
        .then((drafts) => {
          if (!destroyed) mergeDrafts(drafts);
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          void showAlert(message, { title: t("Attachments") });
        });
      return;
    }

    const plainText = clipboard.getData("text/plain");
    if (imageBlobs.length > 0) {
      if (plainText.trim().length > 0) return;
      event.preventDefault();
      if (typeof bridge?.savePastedImage !== "function") {
        void showAlert(
          t("Restart the app to enable attachments (preload outdated)."),
          { title: t("Attachments") },
        );
        return;
      }
      const savePastedImage = bridge.savePastedImage;
      void Promise.all(
        imageBlobs.map(async (file) => {
          const buffer = await file.arrayBuffer();
          return savePastedImage({
            data: new Uint8Array(buffer),
            ...(file.type ? { mimeType: file.type } : {}),
            ...(file.name ? { name: file.name } : {}),
          });
        }),
      )
        .then((results) => {
          if (destroyed) return;
          const saved = results.filter(
            (draft): draft is NonNullable<typeof draft> => draft !== null,
          );
          if (saved.length > 0) mergeDrafts(saved);
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          void showAlert(message, { title: t("Attachments") });
        });
      return;
    }

    if (plainText.length > 0) return;
    const hasTextType = Array.from(clipboard.types ?? []).some((type) =>
      type.toLowerCase().startsWith("text/"),
    );
    if (hasTextType || typeof bridge?.readClipboardImage !== "function") {
      return;
    }
    void bridge
      .readClipboardImage()
      .then((draft) => {
        if (!destroyed && draft) mergeDrafts([draft]);
      })
      .catch(() => {});
  };

  const root = input.composer.root;
  root.addEventListener("dragenter", onDragEnter);
  root.addEventListener("dragover", onDragOver);
  root.addEventListener("dragleave", onDragLeave);
  root.addEventListener("drop", onDrop);
  root.addEventListener("paste", onPaste);

  input.composer.setOnRemoveAttachment((id) => {
    items = items.filter((item) => item.id !== id);
    render();
  });
  input.composer.imagesButton.addEventListener("click", onImagesClick);
  input.composer.attachmentsButton.addEventListener(
    "click",
    onAttachmentsClick,
  );
  render();

  return {
    getAttachments: () => items.map((item) => ({ ...item })),
    restore: (drafts: PendingAttachment[]) => {
      mergeDrafts(drafts);
    },
    clear: () => {
      items = [];
      render();
    },
    destroy: () => {
      destroyed = true;
      root.removeEventListener("dragenter", onDragEnter);
      root.removeEventListener("dragover", onDragOver);
      root.removeEventListener("dragleave", onDragLeave);
      root.removeEventListener("drop", onDrop);
      root.removeEventListener("paste", onPaste);
      input.composer.imagesButton.removeEventListener("click", onImagesClick);
      input.composer.attachmentsButton.removeEventListener(
        "click",
        onAttachmentsClick,
      );
      input.composer.setOnRemoveAttachment(null);
      input.composer.setFileDragOver(false);
      items = [];
    },
  };
}
