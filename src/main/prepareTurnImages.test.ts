import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AttachmentDraft } from "../agent/ipcTypes.js";
import type { Message } from "../session/types.js";
import type { LlmProvider, WorkspaceSettings } from "../settings/types.js";
import {
  hydrateSessionUserImagesForProvider,
  isCompatibleImageUrlForProvider,
  prepareToolRoleImage,
  prepareTurnImageAttachments,
} from "./prepareTurnImages.js";

function provider(overrides?: Partial<LlmProvider>): LlmProvider {
  return {
    id: "minimax",
    name: "MiniMax M4",
    baseUrl: "https://api.minimax.cn/v1",
    modelId: "MiniMax-M4",
    supportsMultimodal: true,
    ...overrides,
  };
}

function settingsWith(
  p: LlmProvider,
  extra?: Partial<WorkspaceSettings>,
): WorkspaceSettings {
  return {
    providers: [p],
    activeProviderId: p.id,
    ...extra,
  };
}

function imageDraft(path = "/tmp/shot.png"): AttachmentDraft {
  return {
    path,
    name: "shot.png",
    kind: "image",
    mimeType: "image/png",
    sizeBytes: 128,
  };
}

describe("prepareTurnImageAttachments", () => {
  it("keeps non-multimodal providers off the inline image path", async () => {
    let embedded = 0;
    const result = await prepareTurnImageAttachments({
      settings: settingsWith(provider({ supportsMultimodal: false })),
      providerId: "minimax",
      client: { baseUrl: "https://api.minimax.cn/v1", apiKey: "k" },
      attachments: [imageDraft()],
      deps: {
        embedBase64: async (attachments) => {
          embedded += 1;
          return { attachments, embedded: 1, failed: 0 };
        },
      },
    });
    assert.equal(result.imageUrls, false);
    assert.equal(embedded, 0);
    assert.equal(result.attachments[0]!.s3, undefined);
  });

  it("falls back to base64 when multimodal url mode has no object storage configured", async () => {
    let uploading = 0;
    let s3Calls = 0;
    const result = await prepareTurnImageAttachments({
      settings: settingsWith(provider()),
      providerId: "minimax",
      client: { baseUrl: "https://api.minimax.cn/v1", apiKey: "k" },
      attachments: [imageDraft()],
      onUploadingImages: () => {
        uploading += 1;
      },
      deps: {
        uploadS3: async (_settings, attachments) => {
          s3Calls += 1;
          return { attachments, uploaded: 0, failed: 0 };
        },
        embedBase64: async (attachments) => {
          for (const a of attachments) {
            if (!a.s3) a.s3 = { url: "data:image/png;base64,AA==", key: "" };
          }
          return { attachments, embedded: attachments.length, failed: 0 };
        },
      },
    });
    assert.equal(result.imageUrls, true);
    assert.equal(uploading, 0);
    assert.equal(s3Calls, 0);
    assert.equal(result.attachments[0]!.s3?.url, "data:image/png;base64,AA==");
  });

  it("falls back to base64 when S3 upload fails for an image", async () => {
    let uploading = 0;
    let s3Calls = 0;
    const result = await prepareTurnImageAttachments({
      settings: settingsWith(provider(), {
        objectStorage: {
          provider: "amazon",
          region: "us-east-1",
          bucket: "my-bucket",
          accessKeyId: "AKIA",
          enabled: true,
        },
      }),
      providerId: "minimax",
      client: { baseUrl: "https://api.minimax.cn/v1", apiKey: "k" },
      attachments: [imageDraft()],
      onUploadingImages: () => {
        uploading += 1;
      },
      deps: {
        uploadS3: async (_settings, attachments) => {
          s3Calls += 1;
          return { attachments, uploaded: 0, failed: 1 };
        },
        embedBase64: async (attachments) => {
          for (const a of attachments) {
            if (!a.s3) a.s3 = { url: "data:image/png;base64,BB==", key: "" };
          }
          return { attachments, embedded: 1, failed: 0 };
        },
      },
    });
    assert.equal(result.imageUrls, true);
    assert.equal(uploading, 1);
    assert.equal(s3Calls, 1);
    assert.equal(result.attachments[0]!.s3?.url, "data:image/png;base64,BB==");
  });

  it("keeps imageUrls enabled on follow-up turns with no new attachments", async () => {
    const result = await prepareTurnImageAttachments({
      settings: settingsWith(provider()),
      providerId: "minimax",
      client: { baseUrl: "https://api.minimax.cn/v1", apiKey: "k" },
      attachments: [],
    });
    assert.equal(result.imageUrls, true);
  });

  it("falls back to base64 for Moonshot when imageInput is unset or file upload fails", async () => {
    const kimiUnset = provider({
      id: "kimi",
      baseUrl: "https://api.moonshot.cn/v1",
      modelId: "kimi-k2",
    });
    const res1 = await prepareTurnImageAttachments({
      settings: settingsWith(kimiUnset),
      providerId: "kimi",
      client: { baseUrl: kimiUnset.baseUrl, apiKey: "k" },
      attachments: [imageDraft()],
      deps: {
        embedBase64: async (attachments) => {
          attachments[0]!.s3 = { url: "data:image/png;base64,CC==", key: "" };
          return { attachments, embedded: 1, failed: 0 };
        },
      },
    });
    assert.equal(res1.imageUrls, true);
    assert.equal(res1.attachments[0]!.s3?.url, "data:image/png;base64,CC==");

    const kimiFile = provider({
      id: "kimi",
      baseUrl: "https://api.moonshot.cn/v1",
      modelId: "kimi-k2",
      imageInput: "file",
    });
    let fileCalls = 0;
    const res2 = await prepareTurnImageAttachments({
      settings: settingsWith(kimiFile),
      providerId: "kimi",
      client: { baseUrl: kimiFile.baseUrl, apiKey: "k" },
      attachments: [imageDraft()],
      deps: {
        uploadFiles: async ({ attachments }) => {
          fileCalls += 1;
          return { attachments, uploaded: 0, failed: 1 };
        },
        embedBase64: async (attachments) => {
          attachments[0]!.s3 = { url: "data:image/png;base64,DD==", key: "" };
          return { attachments, embedded: 1, failed: 0 };
        },
      },
    });
    assert.equal(fileCalls, 1);
    assert.equal(res2.imageUrls, true);
    assert.equal(res2.attachments[0]!.s3?.url, "data:image/png;base64,DD==");
  });

  it("uses base64 inline data instead of S3 URLs for Gemini providers even when object storage is enabled", async () => {
    let s3Calls = 0;
    let uploading = 0;
    const gemini = provider({
      id: "gemini",
      name: "Gemini 4 Hydrogen",
      baseUrl: "https://generativelanguage.googleapis.com",
      modelId: "gemini-4-hydrogen-preview",
      supportsMultimodal: true,
    });
    const result = await prepareTurnImageAttachments({
      settings: settingsWith(gemini, {
        objectStorage: {
          provider: "tencent",
          region: "ap-guangzhou",
          bucket: "jellybot-1252084975",
          accessKeyId: "AKID",
          enabled: true,
        },
      }),
      providerId: "gemini",
      client: { baseUrl: gemini.baseUrl, apiKey: "k" },
      attachments: [imageDraft()],
      onUploadingImages: () => {
        uploading += 1;
      },
      deps: {
        uploadS3: async (_settings, attachments) => {
          s3Calls += 1;
          attachments[0]!.s3 = {
            url: "https://jellybot-1252084975.cos.ap-guangzhou.myqcloud.com/20261209/a.png",
            key: "20261209/a.png",
          };
          return { attachments, uploaded: 1, failed: 0 };
        },
        embedBase64: async (attachments) => {
          attachments[0]!.s3 = { url: "data:image/png;base64,GEM==", key: "" };
          return { attachments, embedded: 1, failed: 0 };
        },
      },
    });
    assert.equal(s3Calls, 0);
    assert.equal(uploading, 0);
    assert.equal(result.imageUrls, true);
    assert.equal(result.attachments[0]!.s3?.url, "data:image/png;base64,GEM==");
  });
});

describe("hydrateSessionUserImagesForProvider", () => {
  it("hydrates prior turn images missing s3 and replaces incompatible ms:// URLs on provider switch", async () => {
    const messages: Message[] = [
      {
        id: "u1",
        role: "user",
        createdAt: 1,
        parts: [
          { type: "text", text: "Old turn before clear" },
          {
            type: "attachment",
            kind: "image",
            uri: "/tmp/old.png",
            mimeType: "image/png",
            name: "old.png",
          },
        ],
      },
      {
        id: "c1",
        role: "system",
        createdAt: 2,
        parts: [{ type: "context_clear", id: "clr", clearedMessageCount: 1 }],
      },
      {
        id: "u2",
        role: "user",
        createdAt: 3,
        parts: [
          { type: "text", text: "See these" },
          {
            type: "attachment",
            kind: "image",
            uri: "/tmp/a.png",
            mimeType: "image/png",
            name: "a.png",
          },
          {
            type: "attachment",
            kind: "image",
            uri: "/tmp/b.png",
            mimeType: "image/png",
            name: "b.png",
            s3: { url: "ms://file-123", key: "file-123" },
          },
          {
            type: "attachment",
            kind: "image",
            uri: "/tmp/deleted.png",
            mimeType: "image/png",
            name: "deleted.png",
            s3: { url: "ms://file-gone", key: "file-gone" },
          },
          {
            type: "attachment",
            kind: "image",
            uri: "/tmp/icon.svg",
            mimeType: "image/svg+xml",
            name: "icon.svg",
          },
        ],
      },
    ];

    const changed = await hydrateSessionUserImagesForProvider({
      settings: settingsWith(provider()),
      providerId: "minimax",
      client: { baseUrl: "https://api.minimax.cn/v1", apiKey: "k" },
      messages,
      deps: {
        embedBase64: async (attachments) => {
          let embedded = 0;
          let failed = 0;
          for (const draft of attachments) {
            if (draft.path === "/tmp/deleted.png") {
              failed += 1;
              continue;
            }
            draft.s3 = { url: `data:image/png;base64,OK:${draft.name}`, key: "" };
            embedded += 1;
          }
          return { attachments, embedded, failed };
        },
      },
    });

    assert.equal(changed, true);
    const oldPart = messages[0]!.parts[1] as { s3?: { url: string } };
    assert.equal(oldPart.s3, undefined);
    const liveParts = messages[2]!.parts as Array<{ s3?: { url: string } }>;
    assert.equal(liveParts[1]!.s3?.url, "data:image/png;base64,OK:a.png");
    assert.equal(liveParts[2]!.s3?.url, "data:image/png;base64,OK:b.png");
    assert.equal(liveParts[3]!.s3, undefined);
    assert.equal(liveParts[4]!.s3, undefined);
  });

  it("checks scheme compatibility per provider", () => {
    const minimax = { baseUrl: "https://api.minimax.cn/v1" };
    const moonshot = { baseUrl: "https://api.moonshot.cn/v1" };
    const gemini = { baseUrl: "https://generativelanguage.googleapis.com" };
    const geminiProxy = { baseUrl: "https://proxy.example/v1beta", apiProtocol: "gemini" as const };
    assert.equal(isCompatibleImageUrlForProvider("data:image/png;base64,AA", minimax), true);
    assert.equal(isCompatibleImageUrlForProvider("data:image/png;base64,AA", moonshot), true);
    assert.equal(isCompatibleImageUrlForProvider("data:image/png;base64,AA", gemini), true);
    assert.equal(isCompatibleImageUrlForProvider("https://bucket.example/a.png", minimax), true);
    assert.equal(isCompatibleImageUrlForProvider("https://bucket.example/a.png", moonshot), false);
    assert.equal(isCompatibleImageUrlForProvider("https://bucket.example/a.png", gemini), false);
    assert.equal(isCompatibleImageUrlForProvider("https://bucket.example/a.png", geminiProxy), false);
    assert.equal(
      isCompatibleImageUrlForProvider("https://generativelanguage.googleapis.com/v1beta/files/abc123", gemini),
      true,
    );
    assert.equal(isCompatibleImageUrlForProvider("ms://file-1", moonshot), true);
    assert.equal(isCompatibleImageUrlForProvider("ms://file-1", minimax), false);
    assert.equal(isCompatibleImageUrlForProvider("ms://file-1", gemini), false);
  });

  it("re-encodes prior COS URLs to base64 when switching a session to Gemini", async () => {
    const gemini = provider({
      id: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com",
      modelId: "gemini-4-hydrogen-preview",
      supportsMultimodal: true,
    });
    const messages: Message[] = [
      {
        id: "u1",
        role: "user",
        createdAt: 1,
        parts: [
          { type: "text", text: "See this" },
          {
            type: "attachment",
            kind: "image",
            uri: "/tmp/cos-shot.png",
            mimeType: "image/png",
            name: "cos-shot.png",
            s3: {
              url: "https://jellybot-1252084975.cos.ap-guangzhou.myqcloud.com/20261209/a.png?X-Amz-Signature=abc",
              key: "20261209/a.png",
            },
          },
        ],
      },
    ];
    let s3Calls = 0;
    const changed = await hydrateSessionUserImagesForProvider({
      settings: settingsWith(gemini, {
        objectStorage: {
          provider: "tencent",
          region: "ap-guangzhou",
          bucket: "jellybot-1252084975",
          accessKeyId: "AKID",
          enabled: true,
        },
      }),
      providerId: "gemini",
      client: { baseUrl: gemini.baseUrl, apiKey: "k" },
      messages,
      deps: {
        uploadS3: async (_settings, attachments) => {
          s3Calls += 1;
          return { attachments, uploaded: 0, failed: 0 };
        },
        embedBase64: async (attachments) => {
          attachments[0]!.s3 = { url: "data:image/png;base64,REHYDRATED==", key: "" };
          return { attachments, embedded: 1, failed: 0 };
        },
      },
    });
    assert.equal(changed, true);
    assert.equal(s3Calls, 0);
    const part = messages[0]!.parts[1] as { s3?: { url: string } };
    assert.equal(part.s3?.url, "data:image/png;base64,REHYDRATED==");
  });
});

describe("prepareToolRoleImage", () => {
  it("falls back to base64 for non-bigmodel url transport when S3 is unconfigured", async () => {
    const result = await prepareToolRoleImage({
      settings: settingsWith(provider()),
      provider: provider(),
      transport: "url",
      imagePath: "/tmp/shot.png",
      mimeType: "image/png",
      deps: {
        embedBase64: async (attachments) => {
          attachments[0]!.s3 = { url: "data:image/png;base64,EE==", key: "" };
          return { attachments, embedded: 1, failed: 0 };
        },
      },
    });
    assert.deepEqual(result, { url: "data:image/png;base64,EE==", key: "" });
  });

  it("never falls back to base64 for bigmodel url transport", async () => {
    let embedded = 0;
    const glm = provider({
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      modelId: "glm-5.3-flash",
    });
    const result = await prepareToolRoleImage({
      settings: settingsWith(glm),
      provider: glm,
      transport: "url",
      imagePath: "/tmp/shot.png",
      mimeType: "image/png",
      deps: {
        embedBase64: async (attachments) => {
          embedded += 1;
          return { attachments, embedded: 1, failed: 0 };
        },
      },
    });
    assert.equal(result, null);
    assert.equal(embedded, 0);
  });

  it("always embeds base64 instead of S3 URLs for Gemini tool-role images", async () => {
    let s3Calls = 0;
    const gemini = provider({
      id: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com",
      modelId: "gemini-4-hydrogen-preview",
    });
    const result = await prepareToolRoleImage({
      settings: settingsWith(gemini, {
        objectStorage: {
          provider: "tencent",
          region: "ap-guangzhou",
          bucket: "jellybot-1252084975",
          accessKeyId: "AKID",
          enabled: true,
        },
      }),
      provider: gemini,
      transport: "url",
      imagePath: "/tmp/shot.png",
      mimeType: "image/png",
      deps: {
        uploadS3: async (_settings, attachments) => {
          s3Calls += 1;
          attachments[0]!.s3 = { url: "https://cos.example/a.png", key: "a.png" };
          return { attachments, uploaded: 1, failed: 0 };
        },
        embedBase64: async (attachments) => {
          attachments[0]!.s3 = { url: "data:image/png;base64,TOOLGEM==", key: "" };
          return { attachments, embedded: 1, failed: 0 };
        },
      },
    });
    assert.equal(s3Calls, 0);
    assert.deepEqual(result, { url: "data:image/png;base64,TOOLGEM==", key: "" });
  });
});
