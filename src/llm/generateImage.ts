import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  agentLogError,
  agentLogInfo,
  agentLogWarn,
} from "../logging/agentLog.js";
import {
  imageGenEndpoint,
  resolveGeminiImageMode,
  resolveImageGenApiProtocol,
  type ImageGenApiProtocol,
} from "./apiProtocol.js";
import { buildLlmRequestHeaders } from "./requestHeaders.js";
import { withLlmUserAgent } from "./userAgent.js";
import type { LlmRequestMeta } from "./types.js";

export const IMAGEGEN_REQUEST_TIMEOUT_MS = 300_000;
export const IMAGEGEN_DOWNLOAD_TIMEOUT_MS = 30_000;
export const IMAGEGEN_MAX_BYTES = 32 * 1024 * 1024;

const GEMINI_STANDARD_RATIOS: ReadonlyArray<readonly [string, number]> = [
  ["1:1", 1],
  ["2:3", 2 / 3],
  ["3:2", 3 / 2],
  ["3:4", 3 / 4],
  ["4:3", 4 / 3],
  ["4:5", 4 / 5],
  ["5:4", 5 / 4],
  ["9:16", 9 / 16],
  ["16:9", 16 / 9],
  ["21:9", 21 / 9],
];

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

function combinedSignal(
  caller: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}

function isTimeoutError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "TimeoutError" || err.name === "AbortError")
  );
}

type ImagesGenerationItem = {
  b64_json?: unknown;
  url?: unknown;
};

type ImagesGenerationResponse = {
  data?: unknown;
  error?: { message?: unknown; code?: unknown; status?: unknown } | null;
  message?: unknown;
};

type GeminiInlineData = {
  mimeType?: unknown;
  mime_type?: unknown;
  data?: unknown;
};

type GeminiResponsePart = {
  text?: unknown;
  thought?: unknown;
  inlineData?: GeminiInlineData;
  inline_data?: GeminiInlineData;
};

type GeminiCandidate = {
  content?: {
    parts?: GeminiResponsePart[];
  };
  finishReason?: unknown;
  finishMessage?: unknown;
};

type GeminiGenerateContentResponse = {
  candidates?: GeminiCandidate[];
  promptFeedback?: {
    blockReason?: unknown;
    blockReasonMessage?: unknown;
  };
  error?: { message?: unknown; code?: unknown; status?: unknown } | null;
};

type ImagenPrediction = {
  bytesBase64Encoded?: unknown;
  mimeType?: unknown;
  raiFilteredReason?: unknown;
};

type ImagenPredictResponse = {
  predictions?: ImagenPrediction[];
  error?: { message?: unknown; code?: unknown; status?: unknown } | null;
};

async function readErrorMessage(response: Response): Promise<string> {
  let detail = "";
  try {
    const payload = (await response.json()) as ImagesGenerationResponse;
    const err = payload?.error;
    if (err && typeof err === "object") {
      const codeStr =
        typeof err.code === "string" && err.code.trim()
          ? err.code.trim()
          : typeof err.status === "string" && err.status.trim()
            ? err.status.trim()
            : typeof err.code === "number" && Number.isFinite(err.code)
              ? String(err.code)
              : "";
      const code = codeStr ? ` (${codeStr})` : "";
      const message =
        typeof err.message === "string" && err.message.trim()
          ? err.message.trim()
          : "";
      detail = `${message}${code}`.trim();
    } else if (typeof payload?.message === "string" && payload.message.trim()) {
      detail = payload.message.trim();
    }
  } catch {
  }
  return detail ? `: ${detail}` : "";
}

export function sniffImageMime(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (
    bytes.length >= 3 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46
  ) {
    return "image/gif";
  }
  return null;
}

export function imageExtensionForMime(mimeType: string): string {
  switch (mimeType) {
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    case "image/png":
      return "png";
    default:
      return "png";
  }
}

export type GenerateImageClientConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  apiProtocol?: ImageGenApiProtocol;
  rawEndpoint?: boolean;
};

export type GenerateImageInput = {
  client: GenerateImageClientConfig;
  prompt: string;
  size?: string;
  aspectRatio?: string;
  watermark?: boolean;
  images?: string[];
  signal?: AbortSignal;
  meta?: LlmRequestMeta;
};

export type GenerateImageResult = {
  bytes: Uint8Array;
  mimeType: string;
};

function guardSize(bytes: Uint8Array): void {
  if (bytes.length === 0) {
    throw new Error("Image generation returned an empty image");
  }
  if (bytes.length > IMAGEGEN_MAX_BYTES) {
    throw new Error(
      `Image generation returned ${bytes.length} bytes; max ${IMAGEGEN_MAX_BYTES}`,
    );
  }
}

function closestGeminiAspectRatio(width: number, height: number): string {
  const target = width / height;
  let bestLabel = "1:1";
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const [label, ratio] of GEMINI_STANDARD_RATIOS) {
    const delta = Math.abs(Math.log(target / ratio));
    if (delta < bestDelta) {
      bestDelta = delta;
      bestLabel = label;
    }
  }
  return bestLabel;
}

export function resolveGeminiImageConfig(input: {
  size?: string;
  aspectRatio?: string;
}): { aspectRatio?: string; imageSize?: string } {
  let aspectRatio = input.aspectRatio?.trim() || undefined;
  let imageSize: string | undefined;
  const rawSize = input.size?.trim();
  if (rawSize) {
    if (/^512px$/i.test(rawSize)) {
      imageSize = "512px";
    } else if (/^[124]k$/i.test(rawSize)) {
      imageSize = rawSize.toUpperCase();
    } else if (/^\d+:\d+$/.test(rawSize)) {
      if (!aspectRatio) aspectRatio = rawSize;
    } else {
      const dims = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(rawSize);
      if (dims) {
        const width = Number(dims[1]);
        const height = Number(dims[2]);
        if (width > 0 && height > 0 && !aspectRatio) {
          aspectRatio = closestGeminiAspectRatio(width, height);
        }
      }
    }
  }
  return {
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(imageSize ? { imageSize } : {}),
  };
}

function inferImageMimeFromUrl(url: string): string | undefined {
  const clean = url.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) return "image/jpeg";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".gif")) return "image/gif";
  return undefined;
}

function toGeminiImagePart(item: string): Record<string, unknown> {
  const trimmed = item.trim();
  const dataMatch = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(trimmed);
  if (dataMatch) {
    return {
      inlineData: {
        mimeType: dataMatch[1]!.trim(),
        data: dataMatch[2]!.replace(/\s+/g, ""),
      },
    };
  }
  if (/^https?:\/\//i.test(trimmed)) {
    const mimeType = inferImageMimeFromUrl(trimmed);
    return {
      fileData: {
        fileUri: trimmed,
        ...(mimeType ? { mimeType } : {}),
      },
    };
  }
  const cleaned = trimmed.replace(/\s+/g, "");
  const bytes = new Uint8Array(Buffer.from(cleaned, "base64"));
  const mimeType = sniffImageMime(bytes) ?? "image/png";
  return {
    inlineData: {
      mimeType,
      data: cleaned,
    },
  };
}

function decodeBase64Image(
  b64: string,
  declaredMime?: string,
): GenerateImageResult {
  const bytes = new Uint8Array(Buffer.from(b64, "base64"));
  guardSize(bytes);
  const cleanDeclared = declaredMime?.split(";")[0]?.trim().toLowerCase() ?? "";
  const mimeType =
    sniffImageMime(bytes) ??
    (cleanDeclared.startsWith("image/") ? cleanDeclared : "image/png");
  return { bytes, mimeType };
}

async function downloadImage(
  url: string,
  callerSignal: AbortSignal | undefined,
): Promise<GenerateImageResult> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: withLlmUserAgent({ Accept: "image/*" }),
      signal: combinedSignal(callerSignal, IMAGEGEN_DOWNLOAD_TIMEOUT_MS),
    });
  } catch (err) {
    if (callerSignal?.aborted) throw new Error("Request cancelled");
    if (isTimeoutError(err)) {
      throw new Error(
        `Image download timed out after ${IMAGEGEN_DOWNLOAD_TIMEOUT_MS}ms`,
      );
    }
    throw new Error(err instanceof Error ? err.message : String(err));
  }
  if (!response.ok) {
    throw new Error(`Image download failed (HTTP ${response.status})`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  guardSize(bytes);
  const headerMime =
    response.headers
      .get("content-type")
      ?.split(";")[0]
      ?.trim()
      .toLowerCase() ?? "";
  const sniffed = sniffImageMime(bytes);
  const mimeType =
    sniffed ?? (headerMime.startsWith("image/") ? headerMime : "image/png");
  return { bytes, mimeType };
}

function parseGeminiGenerateContentResult(
  payload: GeminiGenerateContentResponse,
): GenerateImageResult {
  const candidates = Array.isArray(payload.candidates) ? payload.candidates : [];
  let finalImage: { data: string; mimeType?: string } | null = null;
  let thoughtFallback: { data: string; mimeType?: string } | null = null;
  const textNotes: string[] = [];

  for (const candidate of candidates) {
    const parts = Array.isArray(candidate?.content?.parts)
      ? candidate.content.parts
      : [];
    for (const part of parts) {
      if (!part || typeof part !== "object") continue;
      const inline = part.inlineData ?? part.inline_data;
      if (inline && typeof inline === "object" && typeof inline.data === "string" && inline.data.trim()) {
        const mime =
          typeof inline.mimeType === "string"
            ? inline.mimeType
            : typeof inline.mime_type === "string"
              ? inline.mime_type
              : undefined;
        const entry = {
          data: inline.data.trim(),
          ...(mime ? { mimeType: mime } : {}),
        };
        if (part.thought === true) {
          thoughtFallback = entry;
        } else {
          finalImage = entry;
        }
      }
      if (part.thought !== true && typeof part.text === "string" && part.text.trim()) {
        textNotes.push(part.text.trim());
      }
    }
    if (finalImage) break;
  }

  const chosen = finalImage ?? thoughtFallback;
  if (chosen) {
    return decodeBase64Image(chosen.data, chosen.mimeType);
  }

  const blockReason =
    typeof payload.promptFeedback?.blockReason === "string"
      ? payload.promptFeedback.blockReason.trim()
      : "";
  const blockMessage =
    typeof payload.promptFeedback?.blockReasonMessage === "string"
      ? payload.promptFeedback.blockReasonMessage.trim()
      : "";
  if (blockReason && blockReason !== "BLOCK_REASON_UNSPECIFIED") {
    const suffix = blockMessage ? `: ${blockMessage}` : "";
    throw new Error(
      `Image generation blocked by Gemini (${blockReason}${suffix})`,
    );
  }

  const firstCandidate = candidates[0];
  const finishReason =
    typeof firstCandidate?.finishReason === "string"
      ? firstCandidate.finishReason.trim()
      : "";
  const finishMessage =
    typeof firstCandidate?.finishMessage === "string"
      ? firstCandidate.finishMessage.trim()
      : "";
  if (finishReason && finishReason !== "STOP" && finishReason !== "FINISH_REASON_UNSPECIFIED") {
    const suffix = finishMessage ? `: ${finishMessage}` : "";
    throw new Error(
      `Gemini returned no image (${finishReason}${suffix})`,
    );
  }

  const note = textNotes.join(" ").trim();
  if (note) {
    const clipped = note.length > 240 ? `${note.slice(0, 240)}…` : note;
    throw new Error(`Gemini returned text instead of an image: ${clipped}`);
  }

  throw new Error("Gemini image generation response contains no image data");
}

function parseImagenPredictResult(
  payload: ImagenPredictResponse,
): GenerateImageResult {
  const predictions = Array.isArray(payload.predictions)
    ? payload.predictions
    : [];
  let filterReason = "";
  for (const pred of predictions) {
    if (!pred || typeof pred !== "object") continue;
    if (
      typeof pred.bytesBase64Encoded === "string" &&
      pred.bytesBase64Encoded.trim()
    ) {
      const mime =
        typeof pred.mimeType === "string" ? pred.mimeType : undefined;
      return decodeBase64Image(pred.bytesBase64Encoded.trim(), mime);
    }
    if (
      !filterReason &&
      typeof pred.raiFilteredReason === "string" &&
      pred.raiFilteredReason.trim()
    ) {
      filterReason = pred.raiFilteredReason.trim();
    }
  }
  if (filterReason) {
    throw new Error(`Imagen blocked image generation: ${filterReason}`);
  }
  throw new Error("Imagen response contains no image data (missing bytesBase64Encoded)");
}

export async function generateImage(
  input: GenerateImageInput,
): Promise<GenerateImageResult> {
  const prompt = input.prompt.trim();
  if (!prompt) throw new Error("Prompt is empty");

  const protocol = resolveImageGenApiProtocol(input.client);
  const geminiMode =
    protocol === "gemini" ? resolveGeminiImageMode(input.client) : null;
  const endpoint = imageGenEndpoint(input.client, protocol);

  if (
    protocol === "gemini" &&
    geminiMode === "predict" &&
    input.images &&
    input.images.length > 0
  ) {
    throw new Error(
      "Imagen :predict models do not support reference images; use a Gemini native image model (e.g. gemini-2.5-flash-image) for image-to-image.",
    );
  }

  const startedAt = Date.now();
  const fields = {
    host: hostOf(input.client.baseUrl),
    model: input.client.model,
    protocol,
    ...(geminiMode ? { geminiMode } : {}),
    purpose: "image_generation" as const,
    ...(input.meta?.sessionId ? { sessionId: input.meta.sessionId } : {}),
    ...(input.meta?.iteration !== undefined
      ? { iteration: input.meta.iteration }
      : {}),
  };
  agentLogInfo("imagegen.request", {
    ...fields,
    promptChars: prompt.length,
    ...(input.size?.trim() ? { size: input.size.trim() } : {}),
    ...(input.aspectRatio?.trim()
      ? { aspectRatio: input.aspectRatio.trim() }
      : {}),
    ...(input.images?.length ? { imageCount: input.images.length } : {}),
  });

  let body: Record<string, unknown>;
  if (protocol === "gemini") {
    const imageConfig = resolveGeminiImageConfig({
      ...(input.size ? { size: input.size } : {}),
      ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
    });
    if (geminiMode === "predict") {
      const parameters: Record<string, unknown> = { sampleCount: 1 };
      if (imageConfig.aspectRatio) {
        parameters.aspectRatio = imageConfig.aspectRatio;
      }
      if (imageConfig.imageSize === "1K" || imageConfig.imageSize === "2K") {
        parameters.sampleImageSize = imageConfig.imageSize;
      }
      body = {
        instances: [{ prompt }],
        parameters,
      };
    } else {
      const parts: Array<Record<string, unknown>> = [{ text: prompt }];
      if (input.images && input.images.length > 0) {
        for (const image of input.images) {
          if (image.trim()) parts.push(toGeminiImagePart(image));
        }
      }
      const generationConfig: Record<string, unknown> = {
        responseModalities: ["TEXT", "IMAGE"],
        ...(Object.keys(imageConfig).length > 0 ? { imageConfig } : {}),
      };
      body = {
        contents: [{ role: "user", parts }],
        generationConfig,
      };
    }
  } else {
    body = {
      model: input.client.model,
      prompt,
      ...(input.size?.trim() ? { size: input.size.trim() } : {}),
      ...(typeof input.watermark === "boolean"
        ? { watermark: input.watermark }
        : {}),
      ...(input.images && input.images.length > 0
        ? { image: input.images }
        : {}),
    };
  }

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: buildLlmRequestHeaders({
        url: endpoint,
        apiKey: input.client.apiKey,
        authStyle: protocol === "gemini" ? "google_api_key" : "bearer",
        contentType: "application/json",
        accept: "application/json",
        ...(input.meta?.sessionId ? { sessionId: input.meta.sessionId } : {}),
      }),
      body: JSON.stringify(body),
      signal: combinedSignal(input.signal, IMAGEGEN_REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    if (input.signal?.aborted) {
      agentLogWarn("imagegen.cancelled", {
        ...fields,
        durationMs: Date.now() - startedAt,
      });
      throw new Error("Request cancelled");
    }
    const message = isTimeoutError(err)
      ? `Image generation timed out after ${IMAGEGEN_REQUEST_TIMEOUT_MS}ms`
      : err instanceof Error
        ? err.message
        : String(err);
    agentLogError("imagegen.error", {
      ...fields,
      message,
      durationMs: Date.now() - startedAt,
    });
    throw new Error(message);
  }

  if (!response.ok) {
    const message = `Image generation failed (HTTP ${response.status}${await readErrorMessage(response)})`;
    agentLogError("imagegen.error", {
      ...fields,
      httpStatus: response.status,
      durationMs: Date.now() - startedAt,
    });
    throw new Error(message);
  }

  let rawPayload: unknown;
  try {
    rawPayload = await response.json();
  } catch {
    throw new Error("Image generation endpoint returned invalid JSON");
  }

  let result: GenerateImageResult | null = null;
  if (protocol === "gemini") {
    result =
      geminiMode === "predict"
        ? parseImagenPredictResult(rawPayload as ImagenPredictResponse)
        : parseGeminiGenerateContentResult(
            rawPayload as GeminiGenerateContentResponse,
          );
  } else {
    const payload = rawPayload as ImagesGenerationResponse;
    const entries = Array.isArray(payload.data)
      ? (payload.data as unknown[])
      : [];
    let b64Item: string | null = null;
    let urlItem: string | null = null;
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as ImagesGenerationItem;
      if (typeof item.b64_json === "string" && item.b64_json && !b64Item) {
        b64Item = item.b64_json;
        break;
      }
      if (typeof item.url === "string" && item.url && !urlItem) {
        urlItem = item.url;
      }
    }

    result = b64Item
      ? decodeBase64Image(b64Item)
      : urlItem
        ? await downloadImage(urlItem, input.signal)
        : null;

    if (!result) {
      throw new Error(
        "Image generation response contains no image data (missing b64_json / url)",
      );
    }
  }

  agentLogInfo("imagegen.result", {
    ...fields,
    imageBytes: result.bytes.length,
    mimeType: result.mimeType,
    durationMs: Date.now() - startedAt,
  });
  return result;
}

function fileStamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export type SaveGeneratedImageResult = {
  filePath: string;
  sizeBytes: number;
  mimeType: string;
};

export async function saveGeneratedImage(
  bytes: Uint8Array,
  mimeType: string,
  outputDir: string,
): Promise<SaveGeneratedImageResult> {
  await mkdir(outputDir, { recursive: true });
  const rand = randomBytes(2).toString("hex");
  const filePath = join(
    outputDir,
    `img-${fileStamp()}-${rand}.${imageExtensionForMime(mimeType)}`,
  );
  await writeFile(filePath, bytes);
  return { filePath, sizeBytes: bytes.length, mimeType };
}
