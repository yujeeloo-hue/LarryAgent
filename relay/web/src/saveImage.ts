export type SaveImageOutcome = "download" | "shared" | "cancelled" | "preview";

export interface SaveImageNavigator {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  canShare?: (data: { files: File[] }) => boolean;
  share?: (data: { files: File[] }) => Promise<void>;
}

export interface SaveImageWindow {
  matchMedia?: (query: string) => { matches: boolean };
}

export interface SaveImageEnv {
  navigator?: SaveImageNavigator | undefined;
  window?: SaveImageWindow | undefined;
  FileCtor?: typeof File | undefined;
}

const EXT_BY_MIME: Record<string, readonly string[]> = {
  "image/jpeg": [".jpg", ".jpeg"],
  "image/jpg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
  "image/gif": [".gif"],
  "image/svg+xml": [".svg"],
};

const DATA_URL_IMAGE_RE = /^data:(image\/[^;,]+);base64,([\s\S]+)$/i;

export function mimeFromDataUrl(dataUrl: string): string | null {
  const match = DATA_URL_IMAGE_RE.exec(dataUrl.trim());
  return match ? match[1]!.trim().toLowerCase() : null;
}

export function alignImageFilename(name: string, mimeType: string): string {
  const trimmed = name.trim() || "image";
  const normalizedMime = mimeType.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  const allowed = EXT_BY_MIME[normalizedMime];
  if (!allowed) return trimmed;
  const lower = trimmed.toLowerCase();
  if (allowed.some((ext) => lower.endsWith(ext))) return trimmed;
  const dot = trimmed.lastIndexOf(".");
  const stem = dot > 0 ? trimmed.slice(0, dot) : trimmed;
  return `${stem}${allowed[0]!}`;
}

export function isTouchMobileDevice(env?: SaveImageEnv): boolean {
  const win = env && "window" in env ? env.window : (typeof window !== "undefined" ? window : undefined);
  const nav = env && "navigator" in env ? env.navigator : (typeof navigator !== "undefined" ? navigator : undefined);
  const ua = nav?.userAgent ?? "";
  if (/iPhone|iPad|iPod|Android/i.test(ua)) return true;
  const platform = nav?.platform ?? ua;
  if ((nav?.maxTouchPoints ?? 0) > 1 && /Mac/i.test(platform)) return true;
  return win?.matchMedia?.("(pointer: coarse)")?.matches === true;
}

export function dataUrlToImageFile(
  dataUrl: string,
  name: string,
  FileCtor: typeof File | undefined = typeof File !== "undefined" ? File : undefined,
): File | null {
  if (typeof FileCtor !== "function") return null;
  const match = DATA_URL_IMAGE_RE.exec(dataUrl.trim());
  if (!match) return null;
  const mimeType = match[1]!.trim().toLowerCase();
  const base64 = match[2]!.replace(/\s+/g, "");
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new FileCtor([bytes], alignImageFilename(name, mimeType), { type: mimeType });
  } catch {
    return null;
  }
}

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && (err as { name?: unknown }).name === "AbortError");
}

export function saveOrShareImage(options: {
  name: string;
  dataUrl: string;
  preventDefault: () => void;
  onShowPreview: (preview: { name: string; dataUrl: string; file: File | null }) => void;
  env?: SaveImageEnv;
}): Promise<SaveImageOutcome> {
  const { name, dataUrl, preventDefault, onShowPreview, env } = options;
  if (!isTouchMobileDevice(env)) {
    return Promise.resolve("download");
  }
  preventDefault();
  const nav = env && "navigator" in env ? env.navigator : (typeof navigator !== "undefined" ? navigator : undefined);
  const FileCtor = env?.FileCtor ?? (typeof File !== "undefined" ? File : undefined);
  const file = dataUrlToImageFile(dataUrl, name, FileCtor);
  const previewName = file?.name ?? alignImageFilename(name, mimeFromDataUrl(dataUrl) ?? "");
  if (file && typeof nav?.share === "function" && typeof nav.canShare === "function") {
    let shareable = false;
    try {
      shareable = nav.canShare({ files: [file] });
    } catch {
      shareable = false;
    }
    if (shareable) {
      let pending: Promise<void>;
      try {
        pending = nav.share({ files: [file] });
      } catch (err) {
        if (isAbortError(err)) return Promise.resolve("cancelled");
        onShowPreview({ name: previewName, dataUrl, file });
        return Promise.resolve("preview");
      }
      return pending.then(
        () => "shared" as const,
        (err: unknown) => {
          if (isAbortError(err)) return "cancelled" as const;
          onShowPreview({ name: previewName, dataUrl, file });
          return "preview" as const;
        },
      );
    }
  }
  onShowPreview({ name: previewName, dataUrl, file });
  return Promise.resolve("preview");
}
