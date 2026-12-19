import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import {
  resolveGeminiImageMode,
  resolveImageGenApiProtocol,
} from "../../llm/apiProtocol.js";
import {
  generateImage,
  imageExtensionForMime,
  saveGeneratedImage,
  sniffImageMime,
} from "../../llm/generateImage.js";
import { ToolReturnCode } from "../../session/returnCodes.js";
import { imageThumbnailFromBytes } from "../imageThumbnail.js";
import {
  abortIfSignaled,
  displayPath,
  failureResult,
  isAbortError,
  resolveToolPath,
} from "../pathUtil.js";
import type { ToolDefinition, ToolHandler } from "../types.js";

const IMAGE_INPUT_MAX_BYTES = 30 * 1024 * 1024;

export const generateImageDefinition: ToolDefinition = {
  name: "generate_image",
  description:
    "Generate or edit an image from a text prompt with the configured ImageGen " +
    "provider (OpenAI Images-compatible or Google Gemini). Returns the saved " +
    "file path and shows the image inline.",
  parameters: {
    type: "object",
    properties: {
      prompt: {
        type: "string",
        description: "Text description of the image to generate.",
      },
      size: {
        type: "string",
        description:
          'Optional image size string — pixels ("1024x1024") or resolution ' +
          'tiers ("512px"/"1K"/"2K"/"4K" on Volcano Ark seedream or Gemini ' +
          "image models). Enums vary by provider; invalid values are rejected " +
          "by the provider.",
      },
      aspect_ratio: {
        type: "string",
        description:
          'Optional aspect ratio string (e.g. "1:1", "16:9", "9:16", "4:3", ' +
          '"3:4", "3:2", "2:3", "21:9"). Used directly by Google Gemini / ' +
          "Imagen providers.",
      },
      path: {
        type: "string",
        description:
          "Optional absolute output file path. Defaults to " +
          "{workspace}/.jellybot/generated/img-<timestamp>.<ext>.",
      },
      images: {
        type: "array",
        items: { type: "string" },
        description:
          "Optional input image file paths (1-10) for image-to-image / " +
          "reference-image generation. Supported natively on Google Gemini " +
          "image models, or on OpenAI Images profiles with image input " +
          "enabled (e.g. Volcano Ark seedream).",
      },
    },
    required: ["prompt"],
  },
  defaultPermissionLevel: 0,
};

export const generateImageHandler: ToolHandler = async (args, context) => {
  const aborted = abortIfSignaled(context.signal);
  if (aborted) return aborted;

  const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
  if (!prompt) {
    return failureResult(
      'Invalid arguments: "prompt" (non-empty string) is required.',
      ToolReturnCode.InvalidArguments,
    );
  }
  const size =
    typeof args.size === "string" && args.size.trim()
      ? args.size.trim()
      : undefined;
  const aspectRatio =
    typeof args.aspect_ratio === "string" && args.aspect_ratio.trim()
      ? args.aspect_ratio.trim()
      : undefined;
  const imagePaths = Array.isArray(args.images)
    ? args.images.filter(
        (item): item is string =>
          typeof item === "string" && item.trim().length > 0,
      )
    : [];
  if (imagePaths.length > 10) {
    return failureResult(
      'Invalid arguments: "images" accepts at most 10 paths.',
      ToolReturnCode.InvalidArguments,
    );
  }

  if (!context.getImageGenClient) {
    return failureResult(
      "Image generation is not available in this runtime.",
      ToolReturnCode.GenericFailure,
    );
  }

  let client;
  try {
    client = await context.getImageGenClient();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return failureResult(message, ToolReturnCode.GenericFailure);
  }
  if (!client) {
    return failureResult(
      "Image generation is not configured. Set up the ImageGen provider in Setting.",
      ToolReturnCode.GenericFailure,
    );
  }
  const protocol = resolveImageGenApiProtocol(client);
  const geminiMode =
    protocol === "gemini" ? resolveGeminiImageMode(client) : null;
  if (imagePaths.length > 0) {
    if (protocol === "gemini") {
      if (geminiMode === "predict") {
        return failureResult(
          "Imagen :predict models do not support reference images; use a Gemini native image model (e.g. gemini-2.5-flash-image) for image-to-image.",
          ToolReturnCode.GenericFailure,
        );
      }
    } else if (!client.imageInput) {
      return failureResult(
        "The active ImageGen provider does not declare image input support. " +
          "Enable Image input (Base64 or Cloud Storage URL) on the profile in Setting.",
        ToolReturnCode.GenericFailure,
      );
    }
  }

  let explicitPath: string | null = null;
  if (typeof args.path === "string" && args.path.trim()) {
    const resolved = resolveToolPath(args.path.trim(), {
      workspacePath: context.workspacePath,
      allowOutsideWorkspace: context.fullPermissionsEnabled,
    });
    if (!resolved.ok) {
      return failureResult(resolved.reason, resolved.returnCode);
    }
    explicitPath = resolved.path.absolute;
  }

  let wireImages: string[] | undefined;
  if (imagePaths.length > 0) {
    const encoded: string[] = [];
    for (const image of imagePaths) {
      const resolvedImage = resolveToolPath(image, {
        workspacePath: context.workspacePath,
        allowOutsideWorkspace: context.fullPermissionsEnabled,
      });
      if (!resolvedImage.ok) {
        return failureResult(
          resolvedImage.reason,
          resolvedImage.returnCode,
        );
      }
      let bytes: Uint8Array;
      try {
        bytes = await readFile(resolvedImage.path.absolute);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return failureResult(
          `Cannot read input image ${image}: ${message}`,
          ToolReturnCode.GenericFailure,
        );
      }
      if (bytes.byteLength === 0) {
        return failureResult(
          `Input image ${image} is empty.`,
          ToolReturnCode.GenericFailure,
        );
      }
      if (bytes.byteLength > IMAGE_INPUT_MAX_BYTES) {
        return failureResult(
          `Input image ${image} is too large (${bytes.byteLength} bytes; ` +
            `max ${IMAGE_INPUT_MAX_BYTES}).`,
          ToolReturnCode.GenericFailure,
        );
      }
      const sniffed = sniffImageMime(bytes) ?? "image/png";
      if (protocol !== "gemini" && client.imageInput === "url") {
        if (!context.uploadImageGenInput) {
          return failureResult(
            "Image input mode is Cloud Storage URL but object storage upload " +
              "is unavailable. Configure Object Storage in Setting or switch " +
              "the profile to Base64.",
            ToolReturnCode.GenericFailure,
          );
        }
        const ext = `.${imageExtensionForMime(sniffed)}`;
        try {
          encoded.push(
            await context.uploadImageGenInput(bytes, sniffed, ext),
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return failureResult(
            `Failed to upload input image ${image}: ${message}`,
            ToolReturnCode.GenericFailure,
          );
        }
      } else {
        encoded.push(
          `data:${sniffed};base64,${Buffer.from(bytes).toString("base64")}`,
        );
      }
    }
    wireImages = encoded;
  }

  try {
    const generated = await generateImage({
      client,
      prompt,
      ...(size ? { size } : {}),
      ...(aspectRatio ? { aspectRatio } : {}),
      ...(protocol !== "gemini" && typeof client.watermark === "boolean"
        ? { watermark: client.watermark }
        : {}),
      ...(wireImages ? { images: wireImages } : {}),
      ...(context.signal ? { signal: context.signal } : {}),
    });

    const abortedAfterGen = abortIfSignaled(context.signal);
    if (abortedAfterGen) return abortedAfterGen;

    const saved = explicitPath
      ? (await mkdir(dirname(explicitPath), { recursive: true }),
        await writeFile(explicitPath, generated.bytes),
        {
          filePath: explicitPath,
          sizeBytes: generated.bytes.length,
          mimeType: generated.mimeType,
        })
      : await saveGeneratedImage(
          generated.bytes,
          generated.mimeType,
          `${context.workspacePath.replace(/\/+$/, "")}/.jellybot/generated`,
        );

    const shown = displayPath(saved.filePath);
    const thumbnail = await imageThumbnailFromBytes(
      generated.bytes,
      saved.mimeType,
    );
    return {
      returnCode: ToolReturnCode.Success,
      content: [
        {
          type: "text",
          text: `Generated image saved to ${shown} (${saved.sizeBytes} bytes, ${saved.mimeType}).`,
        },
        {
          type: "attachment",
          kind: "image",
          uri: pathToFileURL(saved.filePath).href,
          name: basename(saved.filePath),
          mimeType: saved.mimeType,
          sizeBytes: saved.sizeBytes,
          ...(thumbnail
            ? { thumbnailBase64: thumbnail.base64, thumbnailMimeType: thumbnail.mimeType }
            : {}),
        },
      ],
    };
  } catch (err) {
    if (isAbortError(err) || context.signal?.aborted) {
      return failureResult("Cancelled", ToolReturnCode.Cancelled);
    }
    const message = err instanceof Error ? err.message : String(err);
    return failureResult(message, ToolReturnCode.GenericFailure);
  }
};
