import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { AttachmentDraft } from "../agent/ipcTypes.js";
import { messagesAfterModelWindowFloor } from "../agent/contextCompaction/messagesToOpenAi.js";
import { uploadImageAttachmentsToProviderFiles } from "../llm/providerFileUpload.js";
import { agentLogInfo, agentLogWarn } from "../logging/agentLog.js";
import {
  chatProviderAcceptsImageUrls,
  chatProviderUsesProviderFiles,
  embedImageAttachmentsBase64,
  uploadImageAttachments,
} from "../objectStorage/uploadAttachments.js";
import type { AttachmentPart, Message } from "../session/types.js";
import {
  isGeminiChatProvider,
  isMoonshotProviderBaseUrl,
  resolveActiveObjectStorage,
  type LlmProvider,
  type WorkspaceSettings,
} from "../settings/types.js";
import type { ToolRoleImageTransport } from "../settings/toolRoleImageDefaults.js";
import { isVisionImageRef } from "../tools/fileMeta.js";

export type PrepareTurnImagesDeps = {
  uploadFiles?: typeof uploadImageAttachmentsToProviderFiles;
  uploadS3?: typeof uploadImageAttachments;
  embedBase64?: typeof embedImageAttachmentsBase64;
};

function isBigmodelBaseUrl(baseUrl: string | null | undefined): boolean {
  const trimmed = (baseUrl ?? "").trim();
  if (!trimmed) return false;
  try {
    const host = new URL(trimmed).hostname.toLowerCase();
    return host === "open.bigmodel.cn" || host.endsWith(".bigmodel.cn");
  } catch {
    return false;
  }
}

function attachmentPathFromUri(uri: string): string {
  const trimmed = uri.trim();
  if (trimmed.startsWith("file:")) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function isVisionImageDraft(draft: AttachmentDraft): boolean {
  return draft.kind === "image" && isVisionImageRef(draft.path, draft.mimeType);
}

type ImageCompatProvider = Pick<LlmProvider, "baseUrl"> &
  Partial<Pick<LlmProvider, "modelId" | "rawEndpoint" | "apiProtocol">>;

function isGeminiFilesApiUri(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname.toLowerCase() === "generativelanguage.googleapis.com" &&
      /^\/v1(?:beta|alpha)?\/files\/[^/]+$/i.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export function isCompatibleImageUrlForProvider(
  url: string | undefined,
  provider: ImageCompatProvider | null | undefined,
): boolean {
  const trimmed = (url ?? "").trim();
  const lower = trimmed.toLowerCase();
  if (!lower || !provider) return false;
  if (lower.startsWith("data:")) return true;
  if (lower.startsWith("ms://")) {
    return isMoonshotProviderBaseUrl(provider.baseUrl);
  }
  if (lower.startsWith("http://") || lower.startsWith("https://")) {
    if (isMoonshotProviderBaseUrl(provider.baseUrl)) return false;
    if (isGeminiChatProvider(provider)) return isGeminiFilesApiUri(trimmed);
    return true;
  }
  return false;
}

export async function prepareTurnImageAttachments(options: {
  settings: WorkspaceSettings;
  providerId: string | undefined;
  client: { baseUrl: string; apiKey: string };
  attachments: AttachmentDraft[];
  sessionId?: string;
  onUploadingImages?: () => void;
  deps?: PrepareTurnImagesDeps;
}): Promise<{ imageUrls: boolean; attachments: AttachmentDraft[] }> {
  const { settings, providerId, client, attachments, sessionId, onUploadingImages, deps } = options;
  const provider = providerId
    ? settings.providers.find((p) => p.id === providerId)
    : undefined;
  if (provider?.supportsMultimodal !== true) {
    return { imageUrls: false, attachments };
  }

  for (const draft of attachments) {
    if (!isVisionImageDraft(draft)) continue;
    if (draft.s3 && !isCompatibleImageUrlForProvider(draft.s3.url, provider)) {
      delete draft.s3;
    }
  }

  const pendingImages = attachments.filter(
    (draft) => isVisionImageDraft(draft) && !draft.s3?.url?.trim(),
  );
  if (pendingImages.length === 0) {
    return { imageUrls: true, attachments };
  }

  const uploadFiles = deps?.uploadFiles ?? uploadImageAttachmentsToProviderFiles;
  const uploadS3 = deps?.uploadS3 ?? uploadImageAttachments;
  const embedBase64 = deps?.embedBase64 ?? embedImageAttachmentsBase64;

  let current = attachments;
  if (chatProviderUsesProviderFiles(settings, provider.id)) {
    if (provider.rawEndpoint === true) {
      agentLogWarn("llm.files.raw_endpoint", {
        ...(sessionId ? { sessionId } : {}),
        degraded: pendingImages.length,
      });
    } else {
      onUploadingImages?.();
      const upload = await uploadFiles({
        baseUrl: client.baseUrl,
        apiKey: client.apiKey,
        attachments: current,
      });
      current = upload.attachments;
      if (upload.uploaded > 0 || upload.failed > 0) {
        agentLogInfo("llm.files.turn", {
          ...(sessionId ? { sessionId } : {}),
          uploaded: upload.uploaded,
          failed: upload.failed,
        });
      }
    }
  } else if (
    chatProviderAcceptsImageUrls(settings, provider.id) &&
    resolveActiveObjectStorage(settings)
  ) {
    onUploadingImages?.();
    const upload = await uploadS3(settings, current);
    current = upload.attachments;
    if (upload.uploaded > 0 || upload.failed > 0) {
      agentLogInfo("s3.upload.turn", {
        ...(sessionId ? { sessionId } : {}),
        uploaded: upload.uploaded,
        failed: upload.failed,
      });
    }
  }

  const remaining = current.filter(
    (draft) => isVisionImageDraft(draft) && !draft.s3?.url?.trim(),
  );
  if (remaining.length > 0) {
    const embed = await embedBase64(current);
    current = embed.attachments;
    if (embed.embedded > 0 || embed.failed > 0) {
      agentLogInfo("img.base64.turn", {
        ...(sessionId ? { sessionId } : {}),
        embedded: embed.embedded,
        failed: embed.failed,
      });
    }
  }

  return { imageUrls: true, attachments: current };
}

export async function hydrateSessionUserImagesForProvider(options: {
  settings: WorkspaceSettings;
  providerId: string | undefined;
  client: { baseUrl: string; apiKey: string };
  messages: Message[];
  sessionId?: string;
  onUploadingImages?: () => void;
  deps?: PrepareTurnImagesDeps;
}): Promise<boolean> {
  const { settings, providerId, client, messages, sessionId, onUploadingImages, deps } = options;
  const provider = providerId
    ? settings.providers.find((p) => p.id === providerId)
    : undefined;
  if (provider?.supportsMultimodal !== true) return false;

  const entries: Array<{ part: AttachmentPart; draft: AttachmentDraft }> = [];
  for (const message of messagesAfterModelWindowFloor(messages)) {
    if (message.role !== "user") continue;
    for (const part of message.parts) {
      if (
        part.type !== "attachment" ||
        part.kind !== "image" ||
        !isVisionImageRef(part.uri, part.mimeType)
      ) {
        continue;
      }
      if (part.s3?.url?.trim() && isCompatibleImageUrlForProvider(part.s3.url, provider)) {
        continue;
      }
      const path = attachmentPathFromUri(part.uri);
      entries.push({
        part,
        draft: {
          path,
          name: part.name?.trim() || basename(path) || "image",
          kind: "image",
          mimeType: part.mimeType,
          ...(typeof part.sizeBytes === "number" ? { sizeBytes: part.sizeBytes } : {}),
        },
      });
    }
  }

  if (entries.length === 0) return false;

  await prepareTurnImageAttachments({
    settings,
    providerId,
    client,
    attachments: entries.map((entry) => entry.draft),
    ...(sessionId ? { sessionId } : {}),
    ...(onUploadingImages ? { onUploadingImages } : {}),
    ...(deps ? { deps } : {}),
  });

  let changed = false;
  for (const { part, draft } of entries) {
    if (draft.s3?.url?.trim()) {
      part.s3 = { url: draft.s3.url, key: draft.s3.key };
      changed = true;
    } else if (part.s3 && !isCompatibleImageUrlForProvider(part.s3.url, provider)) {
      delete part.s3;
      changed = true;
    }
  }
  return changed;
}

export async function prepareToolRoleImage(options: {
  settings: WorkspaceSettings;
  provider: ImageCompatProvider | null | undefined;
  transport: ToolRoleImageTransport;
  imagePath: string;
  mimeType: string;
  deps?: Pick<PrepareTurnImagesDeps, "uploadS3" | "embedBase64">;
}): Promise<{ url: string; key: string } | null> {
  const { settings, provider, transport, imagePath, mimeType, deps } = options;
  const uploadS3 = deps?.uploadS3 ?? uploadImageAttachments;
  const embedBase64 = deps?.embedBase64 ?? embedImageAttachmentsBase64;
  const draft: AttachmentDraft = {
    kind: "image",
    path: imagePath,
    mimeType,
    name: basename(imagePath),
  };
  if (transport === "url" && !isGeminiChatProvider(provider)) {
    if (resolveActiveObjectStorage(settings)) {
      await uploadS3(settings, [draft]);
    }
    if (!draft.s3?.url?.trim() && !isBigmodelBaseUrl(provider?.baseUrl)) {
      await embedBase64([draft]);
    }
  } else {
    await embedBase64([draft]);
  }
  return draft.s3?.url?.trim()
    ? { url: draft.s3.url, key: draft.s3.key ?? "" }
    : null;
}
