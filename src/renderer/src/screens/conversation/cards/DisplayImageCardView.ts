import { Camera, ChevronDown, Download, ExternalLink, FolderOpen } from "lucide";
import { createConversationImageElement } from "../../../markdown/conversationImage.js";
import { createLucideIcon } from "../../../ui/originalIcons.js";
import { localFileMediaUrl } from "../../../ui/localFileUrl.js";
import { fileUriToPath } from "../../../ui/filePath.js";
import type { ToolResultSnapshot } from "./ToolInvocationCardView.js";
import { t } from "../../../../../i18n/t.js";

export type DisplayImageCardInput = {
  arguments: unknown;
  result?: ToolResultSnapshot;
  revealLabel?: string;
  onOpen?: (path: string) => void;
  onReveal?: (path: string) => void;
  onSave?: (path: string) => void;
  saveLabel?: string;
  startCollapsed?: boolean;
  title?: string;
  pendingLabel?: string;
};

export type ImageAttachmentCardInput = {
  kind: string;
  uri: string;
  mimeType: string;
  name?: string;
  sizeBytes?: number;
  revealLabel?: string;
  onOpen?: (path: string) => void;
  onReveal?: (path: string) => void;
  onSave?: (path: string) => void;
  saveLabel?: string;
};

type ResolvedImageSource = {
  src: string;
  localPath: string | null;
  remoteUrl: string | null;
  name: string;
};

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)(?:[?#].*)?$/i;

export function isImageAttachmentPart(input: {
  kind?: string;
  mimeType?: string;
  uri?: string;
}): boolean {
  if (input.kind === "image") return true;
  if ((input.mimeType ?? "").toLowerCase().startsWith("image/")) return true;
  const uri = (input.uri ?? "").trim();
  if (/^data:image\//i.test(uri)) return true;
  return IMAGE_EXT_RE.test(uri);
}

function isDataUri(value: string): boolean {
  return /^data:/i.test(value);
}

function isRemoteHttpUri(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function isBlobUri(value: string): boolean {
  return /^blob:/i.test(value);
}

function extFromImageMime(mimeType?: string): string {
  const m = (mimeType ?? "").toLowerCase();
  if (m.includes("jpeg") || m.includes("jpg")) return "jpg";
  if (m.includes("webp")) return "webp";
  if (m.includes("gif")) return "gif";
  if (m.includes("svg")) return "svg";
  if (m.includes("bmp")) return "bmp";
  if (m.includes("avif")) return "avif";
  if (m.includes("icon") || m.includes("ico")) return "ico";
  return "png";
}

function resolveImageSource(
  rawUriOrPath: string,
  options?: { name?: string; mimeType?: string },
): ResolvedImageSource | null {
  const trimmed = rawUriOrPath.trim();
  if (!trimmed) return null;
  if (isDataUri(trimmed)) {
    const ext = extFromImageMime(options?.mimeType || trimmed.slice(5, 32));
    return {
      src: trimmed,
      localPath: null,
      remoteUrl: null,
      name: options?.name?.trim() || `image.${ext}`,
    };
  }
  if (isBlobUri(trimmed)) {
    return {
      src: trimmed,
      localPath: null,
      remoteUrl: null,
      name: options?.name?.trim() || t("Image"),
    };
  }
  if (isRemoteHttpUri(trimmed)) {
    const clean = trimmed.split(/[?#]/, 1)[0] ?? trimmed;
    return {
      src: trimmed,
      localPath: null,
      remoteUrl: trimmed,
      name: options?.name?.trim() || basename(clean),
    };
  }
  const localPath = fileUriToPath(trimmed);
  if (!localPath) return null;
  return {
    src: localFileMediaUrl(localPath),
    localPath,
    remoteUrl: null,
    name: options?.name?.trim() || basename(localPath),
  };
}

export function aspectRatioFromArgs(args: unknown): number | null {
  if (!args || typeof args !== "object") return null;
  const size = (args as Record<string, unknown>).size;
  if (typeof size !== "string") return null;
  const text = size.trim();
  const pixels = text.match(/^(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)$/i);
  if (pixels?.[1] && pixels?.[2]) {
    const ratio = parseFloat(pixels[1]) / parseFloat(pixels[2]);
    return Number.isFinite(ratio) && ratio > 0 ? ratio : null;
  }
  const ratioText = text.match(/^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/);
  if (ratioText?.[1] && ratioText?.[2]) {
    const ratio = parseFloat(ratioText[1]) / parseFloat(ratioText[2]);
    return Number.isFinite(ratio) && ratio > 0 ? ratio : null;
  }
  return null;
}

function sizeTextFromArgs(args: unknown): string | null {
  if (!args || typeof args !== "object") return null;
  const size = (args as Record<string, unknown>).size;
  return typeof size === "string" && size.trim() ? size.trim() : null;
}

export function displayWidthFromArgs(args: unknown): number | null {
  if (!args || typeof args !== "object") return null;
  const size = (args as Record<string, unknown>).size;
  if (typeof size !== "string") return null;
  const pixels = size.trim().match(/^(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)$/i);
  if (!pixels?.[1] || !pixels?.[2]) return null;
  const width = parseFloat(pixels[1]);
  return Number.isFinite(width) && width > 0 ? width : null;
}

function appendGeneratingPlaceholder(
  parent: HTMLElement,
  args: unknown,
  label: string,
): void {
  const box = document.createElement("div");
  box.className = "content-card-display-image-generating";
  const ratio = aspectRatioFromArgs(args);
  if (ratio) box.style.aspectRatio = String(ratio);
  const width = displayWidthFromArgs(args);
  box.style.width = width
    ? `min(100%, ${width}px, 720px)`
    : "min(100%, 480px)";
  box.style.maxWidth = "100%";

  const spinner = document.createElement("span");
  spinner.className = "content-card-display-image-generating-spinner";
  spinner.setAttribute("role", "status");
  spinner.setAttribute("aria-label", label);

  const labelEl = document.createElement("span");
  labelEl.className = "content-card-display-image-generating-label";
  labelEl.textContent = label;

  box.append(spinner, labelEl);

  const size = sizeTextFromArgs(args);
  if (size) {
    const caption = document.createElement("span");
    caption.className = "content-card-display-image-generating-size";
    caption.textContent = size;
    box.append(caption);
  }

  parent.append(box);
}

function pathFromArgs(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const record = args as Record<string, unknown>;
  for (const key of ["path", "output"] as const) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function imageSourceFromResult(
  result: ToolResultSnapshot | undefined,
): ResolvedImageSource | undefined {
  if (!result || result.returnCode !== 0) return undefined;
  for (const part of result.content) {
    if (part.type !== "attachment") continue;
    const uri = typeof part.uri === "string" ? part.uri : "";
    const resolved = resolveImageSource(uri, {
      ...(typeof part.name === "string" ? { name: part.name } : {}),
      ...(typeof part.mimeType === "string" ? { mimeType: part.mimeType } : {}),
    });
    if (resolved) return resolved;
  }
  return undefined;
}

function errorTextFromResult(result: ToolResultSnapshot | undefined): string | null {
  if (!result || result.returnCode === 0) return null;
  for (const part of result.content) {
    if (part.type === "text" && typeof part.text === "string") {
      const text = part.text.trim();
      if (text) return text;
    }
  }
  return t("Failed to display image.");
}

function basename(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

function triggerImageDownload(src: string, name: string): void {
  const link = document.createElement("a");
  link.href = src;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}

function appendImageBody(
  parent: HTMLElement,
  source: ResolvedImageSource,
  input: Pick<DisplayImageCardInput, "revealLabel" | "onOpen" | "onReveal" | "onSave" | "saveLabel">,
): void {
  const figure = document.createElement("figure");
  figure.className = "content-card-display-image-figure";

  const img = createConversationImageElement({
    src: source.src,
    alt: source.name,
    className: "conversation-image content-card-display-image-preview",
  });
  img.addEventListener("error", () => {
    figure.replaceChildren();
    const message = document.createElement("p");
    message.className = "content-card-display-image-error";
    message.textContent = t("Failed to load image.");
    figure.append(message);
  });
  figure.append(img);

  const actions = document.createElement("div");
  actions.className = "content-card-display-image-actions";

  if (source.localPath) {
    const localPath = source.localPath;
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "content-card-display-image-action";
    openBtn.append(
      createLucideIcon(ExternalLink, { size: 14 }),
      document.createTextNode(t("Open")),
    );
    openBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (input.onOpen) input.onOpen(localPath);
      else void window.jellybot?.openPath?.(localPath);
    });

    const revealBtn = document.createElement("button");
    revealBtn.type = "button";
    revealBtn.className = "content-card-display-image-action";
    revealBtn.append(
      createLucideIcon(FolderOpen, { size: 14 }),
      document.createTextNode(input.revealLabel ?? t("Reveal")),
    );
    revealBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (input.onReveal) input.onReveal(localPath);
      else void window.jellybot?.showItemInFolder?.(localPath);
    });

    actions.append(openBtn, revealBtn);
    if (input.onSave) {
      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "content-card-display-image-action action-primary";
      saveBtn.append(
        createLucideIcon(Download, { size: 14 }),
        document.createTextNode(input.saveLabel?.trim() || t("Save As")),
      );
      saveBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        input.onSave?.(localPath);
      });
      actions.append(saveBtn);
    }
  } else {
    if (source.remoteUrl) {
      const remoteUrl = source.remoteUrl;
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "content-card-display-image-action";
      openBtn.append(
        createLucideIcon(ExternalLink, { size: 14 }),
        document.createTextNode(t("Open")),
      );
      openBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        void window.jellybot?.openExternal?.(remoteUrl);
      });
      actions.append(openBtn);
    }
    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "content-card-display-image-action action-primary";
    saveBtn.append(
      createLucideIcon(Download, { size: 14 }),
      document.createTextNode(input.saveLabel?.trim() || t("Save As")),
    );
    saveBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      triggerImageDownload(source.src, source.name);
    });
    actions.append(saveBtn);
  }
  parent.append(figure, actions);
}

export function createImageAttachmentCard(input: ImageAttachmentCardInput): HTMLElement | null {
  const source = resolveImageSource(input.uri, {
    ...(input.name ? { name: input.name } : {}),
    ...(input.mimeType ? { mimeType: input.mimeType } : {}),
  });
  if (!source) return null;
  const card = document.createElement("article");
  card.className = "content-card content-card-display-image";
  card.dataset.mediaKind = "image";
  appendImageBody(card, source, {
    ...(input.revealLabel !== undefined ? { revealLabel: input.revealLabel } : {}),
    ...(input.onOpen ? { onOpen: input.onOpen } : {}),
    ...(input.onReveal ? { onReveal: input.onReveal } : {}),
    ...(input.onSave ? { onSave: input.onSave } : {}),
    saveLabel: input.saveLabel ?? t("Save As"),
  });
  return card;
}

export function createDisplayImageCard(input: DisplayImageCardInput): HTMLElement {
  const resultSource = imageSourceFromResult(input.result);
  const errorText = errorTextFromResult(input.result);
  const collapsed = Boolean(input.startCollapsed);
  const title = input.title?.trim() || "Image";

  if (errorText) {
    const card = document.createElement("article");
    card.className = "content-card content-card-display-image";
    const message = document.createElement("p");
    message.className = "content-card-display-image-error";
    message.textContent = errorText;
    card.append(message);
    return card;
  }

  if (!resultSource && input.pendingLabel) {
    const card = document.createElement("article");
    card.className = "content-card content-card-display-image";
    appendGeneratingPlaceholder(card, input.arguments, input.pendingLabel);
    return card;
  }

  const argPath = pathFromArgs(input.arguments);
  const imageSource = resultSource ?? (argPath ? resolveImageSource(argPath) : null);

  if (!imageSource) {
    const card = document.createElement("article");
    card.className = "content-card content-card-display-image";
    const pending = document.createElement("p");
    pending.className = "content-card-display-image-pending";
    pending.textContent = collapsed ? t("Capturing window…") : t("Loading image…");
    card.append(pending);
    return card;
  }

  if (!collapsed) {
    const card = document.createElement("article");
    card.className = "content-card content-card-display-image";
    appendImageBody(card, imageSource, input);
    return card;
  }

  const card = document.createElement("details");
  card.className =
    "content-card content-card-display-image content-card-display-image-collapsible";
  card.open = false;

  const summary = document.createElement("summary");
  summary.className = "content-card-display-image-summary";

  const left = document.createElement("span");
  left.className = "content-card-display-image-summary-left";
  const icon = createLucideIcon(Camera, { size: 15 });
  icon.classList.add("content-card-display-image-summary-icon");
  const name = document.createElement("span");
  name.className = "content-card-display-image-summary-title";
  name.textContent = title;
  const file = document.createElement("span");
  file.className = "content-card-display-image-summary-file";
  file.textContent = imageSource.name;
  file.title = imageSource.localPath ?? imageSource.remoteUrl ?? imageSource.name;
  left.append(icon, name, file);

  const chevron = createLucideIcon(ChevronDown, { size: 14 });
  chevron.classList.add("content-card-display-image-summary-chevron");

  summary.append(left, chevron);

  const body = document.createElement("div");
  body.className = "content-card-display-image-body";
  appendImageBody(body, imageSource, input);

  card.append(summary, body);
  return card;
}
