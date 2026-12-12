import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { ToolReturnCode } from "../../session/returnCodes.js";
import type { ImageGenClientConfig, ToolExecuteContext } from "../types.js";
import { generateImageHandler } from "./generateImageTool.js";

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52,
]);
const PNG_B64 = Buffer.from(PNG_BYTES).toString("base64");

const realFetch = globalThis.fetch;
const tmpDirs: string[] = [];

after(() => {
  globalThis.fetch = realFetch;
  for (const dir of tmpDirs) void rm(dir, { recursive: true, force: true });
});

function makeContext(
  workspacePath: string,
  client: ImageGenClientConfig,
  uploadImageGenInput?: ToolExecuteContext["uploadImageGenInput"],
): ToolExecuteContext {
  return {
    workspacePath,
    fullPermissionsEnabled: false,
    getImageGenClient: async () => client,
    ...(uploadImageGenInput ? { uploadImageGenInput } : {}),
  };
}

describe("generateImageHandler", () => {
  it("supports native reference images and aspect_ratio on Gemini without imageInput setting or uploader", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jellybot-gen-tool-"));
    tmpDirs.push(dir);
    const refPath = join(dir, "ref.png");
    await writeFile(refPath, PNG_BYTES);

    let capturedBody: Record<string, unknown> | null = null;
    let uploaderCalled = false;
    globalThis.fetch = (async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [{ inlineData: { mimeType: "image/png", data: PNG_B64 } }],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const result = await generateImageHandler(
      {
        prompt: "add a hat",
        aspect_ratio: "16:9",
        size: "2K",
        images: [refPath],
      },
      makeContext(
        dir,
        {
          baseUrl: "https://generativelanguage.googleapis.com/v1beta",
          apiKey: "AIza-test",
          model: "gemini-2.5-flash-image",
          imageInput: "url",
          watermark: true,
        },
        async () => {
          uploaderCalled = true;
          return "https://cos.example.com/should-not-run.png";
        },
      ),
    );

    assert.equal(result.returnCode, ToolReturnCode.Success);
    assert.equal(uploaderCalled, false);
    assert.deepEqual(capturedBody, {
      contents: [
        {
          role: "user",
          parts: [
            { text: "add a hat" },
            { inlineData: { mimeType: "image/png", data: PNG_B64 } },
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
  });

  it("rejects reference images on Imagen :predict models with a clear error", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jellybot-gen-tool-"));
    tmpDirs.push(dir);
    const refPath = join(dir, "ref.png");
    await writeFile(refPath, PNG_BYTES);

    const result = await generateImageHandler(
      { prompt: "edit", images: [refPath] },
      makeContext(dir, {
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        apiKey: "AIza-test",
        model: "imagen-4.0-generate-001",
      }),
    );

    assert.equal(result.returnCode, ToolReturnCode.GenericFailure);
    const text = result.content.find((c) => c.type === "text")?.text ?? "";
    assert.match(text, /Imagen :predict models do not support reference images/);
  });

  it("keeps requiring imageInput opt-in for OpenAI Images profiles", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jellybot-gen-tool-"));
    tmpDirs.push(dir);
    const refPath = join(dir, "ref.png");
    await writeFile(refPath, PNG_BYTES);

    const result = await generateImageHandler(
      { prompt: "edit", images: [refPath] },
      makeContext(dir, {
        baseUrl: "https://open.bigmodel.cn/api/paas/v4",
        apiKey: "test-key",
        model: "cogview-4-250304",
      }),
    );

    assert.equal(result.returnCode, ToolReturnCode.GenericFailure);
    const text = result.content.find((c) => c.type === "text")?.text ?? "";
    assert.match(text, /does not declare image input support/);
  });
});
