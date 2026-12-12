import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  generateImage,
  imageExtensionForMime,
  resolveGeminiImageConfig,
  saveGeneratedImage,
  sniffImageMime,
  type GenerateImageClientConfig,
} from "./generateImage.js";

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52,
]);
const PNG_B64 = Buffer.from(PNG_BYTES).toString("base64");

const CLIENT: GenerateImageClientConfig = {
  baseUrl: "https://open.bigmodel.cn/api/paas/v4",
  apiKey: "test-key",
  model: "cogview-4-250304",
};

const GEMINI_CLIENT: GenerateImageClientConfig = {
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  apiKey: "AIza-test-key",
  model: "gemini-2.5-flash-image",
};

const IMAGEN_CLIENT: GenerateImageClientConfig = {
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  apiKey: "AIza-test-key",
  model: "imagen-4.0-generate-001",
};

const realFetch = globalThis.fetch;
const tmpDirs: string[] = [];

after(() => {
  globalThis.fetch = realFetch;
  for (const dir of tmpDirs) void rm(dir, { recursive: true, force: true });
});

function stubFetch(
  handler: (input: string | URL, init?: RequestInit) => Promise<Response>,
): void {
  globalThis.fetch = ((input: string | URL, init?: RequestInit) =>
    handler(input, init)) as typeof fetch;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("generateImage", () => {
  it("decodes data[].b64_json and sends only whitelisted body fields", async () => {
    let capturedBody: Record<string, unknown> | null = null;
    let capturedUrl = "";
    stubFetch(async (input, init) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({ created: 1, data: [{ b64_json: PNG_B64 }] });
    });

    const result = await generateImage({
      client: CLIENT,
      prompt: "a tiny cat",
      size: "1024x1024",
    });

    assert.equal(capturedUrl, `${CLIENT.baseUrl}/images/generations`);
    assert.deepEqual(capturedBody, {
      model: CLIENT.model,
      prompt: "a tiny cat",
      size: "1024x1024",
    });
    assert.ok(!capturedBody || !("response_format" in capturedBody));
    assert.deepEqual(Array.from(result.bytes), Array.from(PNG_BYTES));
    assert.equal(result.mimeType, "image/png");
  });

  it("downloads data[].url when b64_json is absent", async () => {
    const calls: string[] = [];
    stubFetch(async (input) => {
      calls.push(String(input));
      if (String(input).endsWith("/images/generations")) {
        return jsonResponse({ data: [{ url: "https://oss.example.com/x.png" }] });
      }
      return new Response(PNG_BYTES.slice(), {
        headers: { "Content-Type": "application/png" },
      });
    });

    const result = await generateImage({ client: CLIENT, prompt: "p" });
    assert.equal(calls.length, 2);
    assert.deepEqual(Array.from(result.bytes), Array.from(PNG_BYTES));
    assert.equal(result.mimeType, "image/png");
  });

  it("prefers b64_json over url when both exist", async () => {
    stubFetch(async (input) => {
      if (String(input).endsWith("/images/generations")) {
        return jsonResponse({
          data: [{ url: "https://oss.example.com/never.png", b64_json: PNG_B64 }],
        });
      }
      throw new Error("download must not happen");
    });

    const result = await generateImage({ client: CLIENT, prompt: "p" });
    assert.deepEqual(Array.from(result.bytes), Array.from(PNG_BYTES));
  });

  it("surfaces provider error detail on non-2xx", async () => {
    stubFetch(async () =>
      jsonResponse(
        { error: { code: "1211", message: "模型不存在" } },
        400,
      ),
    );
    await assert.rejects(
      generateImage({ client: CLIENT, prompt: "p" }),
      /HTTP 400: 模型不存在 \(1211\)/,
    );
  });

  it("throws when the response has no image data", async () => {
    stubFetch(async () => jsonResponse({ created: 1, data: [] }));
    await assert.rejects(
      generateImage({ client: CLIENT, prompt: "p" }),
      /no image data/,
    );
  });

  it("honors rawEndpoint by using baseUrl as-is", async () => {
    let capturedUrl = "";
    stubFetch(async (input) => {
      capturedUrl = String(input);
      return jsonResponse({ data: [{ b64_json: PNG_B64 }] });
    });
    await generateImage({
      client: { ...CLIENT, rawEndpoint: true, baseUrl: "https://gw.example.com/v1/images/generations" },
      prompt: "p",
    });
    assert.equal(capturedUrl, "https://gw.example.com/v1/images/generations");
  });

  it("sends watermark only when explicitly true/false", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    stubFetch(async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return jsonResponse({ data: [{ b64_json: PNG_B64 }] });
    });

    await generateImage({ client: CLIENT, prompt: "p" });
    await generateImage({ client: CLIENT, prompt: "p", watermark: true });
    await generateImage({ client: CLIENT, prompt: "p", watermark: false });

    assert.ok(!("watermark" in bodies[0]!), "omitted → field not sent");
    assert.equal(bodies[1]!.watermark, true);
    assert.equal(bodies[2]!.watermark, false);
  });

  it("sends input images as the image body field when provided", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    stubFetch(async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return jsonResponse({ data: [{ b64_json: PNG_B64 }] });
    });

    await generateImage({ client: CLIENT, prompt: "p" });
    await generateImage({
      client: CLIENT,
      prompt: "p",
      images: [
        Buffer.from(PNG_BYTES).toString("base64"),
        "https://cos.example.com/ref-1.png",
      ],
    });

    assert.ok(!("image" in bodies[0]!), "no images → field not sent");
    assert.deepEqual(bodies[1]!.image, [
      Buffer.from(PNG_BYTES).toString("base64"),
      "https://cos.example.com/ref-1.png",
    ]);
  });

  it("calls Gemini generateContent with x-goog-api-key, imageConfig, inlineData refs, and skips thought images", async () => {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const jpegB64 = Buffer.from(jpegBytes).toString("base64");
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> | null = null;
    stubFetch(async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [
                {
                  thought: true,
                  inlineData: { mimeType: "image/jpeg", data: jpegB64 },
                },
                { text: "Generated your cat." },
                {
                  inline_data: { mime_type: "image/png", data: PNG_B64 },
                },
              ],
            },
          },
        ],
      });
    });

    const result = await generateImage({
      client: GEMINI_CLIENT,
      prompt: "turn this into watercolor",
      size: "2K",
      aspectRatio: "16:9",
      watermark: false,
      images: [`data:image/jpeg;base64,${jpegB64}`],
    });

    assert.equal(
      capturedUrl,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
    );
    assert.equal(capturedHeaders["x-goog-api-key"], "AIza-test-key");
    assert.equal(capturedHeaders.Authorization, undefined);
    assert.deepEqual(capturedBody, {
      contents: [
        {
          role: "user",
          parts: [
            { text: "turn this into watercolor" },
            { inlineData: { mimeType: "image/jpeg", data: jpegB64 } },
          ],
        },
      ],
      generationConfig: {
        responseModalities: ["TEXT", "IMAGE"],
        imageConfig: {
          aspectRatio: "16:9",
          imageSize: "2K",
        },
      },
    });
    assert.deepEqual(Array.from(result.bytes), Array.from(PNG_BYTES));
    assert.equal(result.mimeType, "image/png");
  });

  it("supports explicit Gemini protocol on custom proxy gateways", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    stubFetch(async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return jsonResponse({
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [{ inlineData: { mimeType: "image/png", data: PNG_B64 } }],
            },
          },
        ],
      });
    });

    const result = await generateImage({
      client: {
        baseUrl: "https://proxy.example/v1beta",
        apiKey: "proxy-key",
        model: "gemini-3-pro-image-preview",
        apiProtocol: "gemini",
      },
      prompt: "a mountain",
    });

    assert.equal(
      capturedUrl,
      "https://proxy.example/v1beta/models/gemini-3-pro-image-preview:generateContent",
    );
    assert.equal(capturedHeaders["x-goog-api-key"], "proxy-key");
    assert.deepEqual(Array.from(result.bytes), Array.from(PNG_BYTES));
  });

  it("surfaces Gemini prompt blocks, finish reasons, text refusals, and API errors", async () => {
    stubFetch(async () =>
      jsonResponse({
        promptFeedback: {
          blockReason: "SAFETY",
          blockReasonMessage: "Disallowed content",
        },
      }),
    );
    await assert.rejects(
      generateImage({ client: GEMINI_CLIENT, prompt: "p" }),
      /blocked by Gemini \(SAFETY: Disallowed content\)/,
    );

    stubFetch(async () =>
      jsonResponse({
        candidates: [
          {
            finishReason: "IMAGE_SAFETY",
            content: { parts: [] },
          },
        ],
      }),
    );
    await assert.rejects(
      generateImage({ client: GEMINI_CLIENT, prompt: "p" }),
      /Gemini returned no image \(IMAGE_SAFETY\)/,
    );

    stubFetch(async () =>
      jsonResponse({
        candidates: [
          {
            finishReason: "STOP",
            content: { parts: [{ text: "I cannot draw that." }] },
          },
        ],
      }),
    );
    await assert.rejects(
      generateImage({ client: GEMINI_CLIENT, prompt: "p" }),
      /Gemini returned text instead of an image: I cannot draw that\./,
    );

    stubFetch(async () =>
      jsonResponse(
        {
          error: {
            code: 400,
            message: "API key not valid.",
            status: "INVALID_ARGUMENT",
          },
        },
        400,
      ),
    );
    await assert.rejects(
      generateImage({ client: GEMINI_CLIENT, prompt: "p" }),
      /HTTP 400: API key not valid\. \(INVALID_ARGUMENT\)/,
    );
  });

  it("calls Imagen :predict for imagen-* models and rejects reference images", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> | null = null;
    stubFetch(async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({
        predictions: [
          { bytesBase64Encoded: PNG_B64, mimeType: "image/png" },
        ],
      });
    });

    const result = await generateImage({
      client: IMAGEN_CLIENT,
      prompt: "a serene lake",
      aspectRatio: "4:3",
      size: "2K",
    });

    assert.equal(
      capturedUrl,
      "https://generativelanguage.googleapis.com/v1beta/models/imagen-4.0-generate-001:predict",
    );
    assert.equal(capturedHeaders["x-goog-api-key"], "AIza-test-key");
    assert.deepEqual(capturedBody, {
      instances: [{ prompt: "a serene lake" }],
      parameters: {
        sampleCount: 1,
        aspectRatio: "4:3",
        sampleImageSize: "2K",
      },
    });
    assert.deepEqual(Array.from(result.bytes), Array.from(PNG_BYTES));

    await assert.rejects(
      generateImage({
        client: IMAGEN_CLIENT,
        prompt: "edit",
        images: [`data:image/png;base64,${PNG_B64}`],
      }),
      /Imagen :predict models do not support reference images/,
    );
  });

  it("maps size and aspectRatio into Gemini imageConfig", () => {
    assert.deepEqual(resolveGeminiImageConfig({ size: "1K" }), { imageSize: "1K" });
    assert.deepEqual(resolveGeminiImageConfig({ size: "512px" }), { imageSize: "512px" });
    assert.deepEqual(resolveGeminiImageConfig({ size: "16:9" }), { aspectRatio: "16:9" });
    assert.deepEqual(resolveGeminiImageConfig({ size: "1920x1080" }), { aspectRatio: "16:9" });
    assert.deepEqual(resolveGeminiImageConfig({ size: "1536x1024" }), { aspectRatio: "3:2" });
    assert.deepEqual(resolveGeminiImageConfig({ size: "1024x1024", aspectRatio: "9:16" }), {
      aspectRatio: "9:16",
    });
    assert.deepEqual(resolveGeminiImageConfig({ size: "4k", aspectRatio: "3:4" }), {
      aspectRatio: "3:4",
      imageSize: "4K",
    });
  });
});

describe("sniffImageMime", () => {
  it("detects png / jpeg / webp / gif magic bytes", () => {
    assert.equal(sniffImageMime(PNG_BYTES), "image/png");
    assert.equal(
      sniffImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])),
      "image/jpeg",
    );
    assert.equal(
      sniffImageMime(
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
      ),
      "image/webp",
    );
    assert.equal(
      sniffImageMime(new Uint8Array([0x47, 0x49, 0x46, 0x38])),
      "image/gif",
    );
    assert.equal(sniffImageMime(new Uint8Array([0, 1, 2, 3])), null);
  });

  it("maps mime types to extensions", () => {
    assert.equal(imageExtensionForMime("image/png"), "png");
    assert.equal(imageExtensionForMime("image/jpeg"), "jpg");
    assert.equal(imageExtensionForMime("image/webp"), "webp");
    assert.equal(imageExtensionForMime("image/gif"), "gif");
    assert.equal(imageExtensionForMime("unknown"), "png");
  });
});

describe("saveGeneratedImage", () => {
  it("writes a timestamped file with the mime-derived extension", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jellybot-imagegen-"));
    tmpDirs.push(dir);
    const saved = await saveGeneratedImage(PNG_BYTES, "image/png", dir);
    assert.match(saved.filePath, /img-\d{8}-\d{6}-[0-9a-f]{4}\.png$/);
    assert.equal(saved.sizeBytes, PNG_BYTES.length);
    const onDisk = new Uint8Array(await readFile(saved.filePath));
    assert.deepEqual(Array.from(onDisk), Array.from(PNG_BYTES));
  });
});
