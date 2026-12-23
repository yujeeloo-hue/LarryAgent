import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import type { AttachmentDraft } from "../agent/ipcTypes.js";
import { askJev } from "./jevClient.js";
import { chatCompletionOnce, streamChatCompletion } from "./openaiCompatibleClient.js";
import { uploadImageAttachmentsToProviderFiles } from "./providerFileUpload.js";
import {
  buildLlmRequestHeaders,
  LLM_APP_SITE_URL,
  resolvePromptCacheKey,
} from "./requestHeaders.js";
import { runInlineCompletion } from "./runInlineCompletion.js";
import { installLlmUserAgent, LLM_USER_AGENT_APP_NAME } from "./userAgent.js";

const originalFetch = globalThis.fetch;
const tmpDirs: string[] = [];

afterEach(async () => {
  globalThis.fetch = originalFetch;
  installLlmUserAgent(LLM_USER_AGENT_APP_NAME, "1.7.3");
  await Promise.all(
    tmpDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("buildLlmRequestHeaders", () => {
  it("omits placeholder local Authorization on loopback URLs and keeps real keys", () => {
    installLlmUserAgent("Larry Agent", "1.7.3");
    const loopback = buildLlmRequestHeaders({
      url: "http://127.0.0.1:11434/v1/chat/completions",
      apiKey: "local",
      contentType: "application/json",
      accept: "text/event-stream",
      sessionId: "sess-1",
    });
    assert.equal(loopback.Authorization, undefined);
    assert.equal(loopback.Accept, "text/event-stream");
    assert.equal(loopback["X-Session-ID"], "sess-1");
    assert.match(loopback["User-Agent"] ?? "", /^Larry-Agent\/1\.7\.3 /);

    const ipv6 = buildLlmRequestHeaders({
      url: "http://[::1]:8000/v1/models",
      apiKey: "local",
      accept: "application/json",
    });
    assert.equal(ipv6.Authorization, undefined);

    const localWithRealKey = buildLlmRequestHeaders({
      url: "http://localhost:8000/v1/models",
      apiKey: "sk-local-secret",
      accept: "application/json",
    });
    assert.equal(localWithRealKey.Authorization, "Bearer sk-local-secret");

    const remoteEmpty = buildLlmRequestHeaders({
      url: "https://api.example.com/v1/models",
      apiKey: "   ",
    });
    assert.equal(remoteEmpty.Authorization, undefined);
  });

  it("attaches OpenRouter attribution headers only for openrouter.ai hosts", () => {
    installLlmUserAgent("Desk Bot", "1.7.3");
    const openrouter = buildLlmRequestHeaders({
      url: "https://openrouter.ai/api/v1/chat/completions",
      apiKey: "sk-or-test",
    });
    assert.equal(openrouter["HTTP-Referer"], LLM_APP_SITE_URL);
    assert.equal(openrouter["X-Title"], "Desk Bot");

    const other = buildLlmRequestHeaders({
      url: "https://api.deepseek.com/v1/chat/completions",
      apiKey: "sk-ds-test",
    });
    assert.equal(other["HTTP-Referer"], undefined);
    assert.equal(other["X-Title"], undefined);
  });

  it("lets extraHeaders override defaults case-insensitively without duplicate keys", () => {
    const headers = buildLlmRequestHeaders({
      url: "https://openrouter.ai/api/v1/responses",
      apiKey: "sk-or-test",
      accept: "text/event-stream",
      sessionId: "sess-default",
      extraHeaders: {
        "x-session-id": "sess-custom",
        accept: "application/json",
        "x-title": "Override Title",
      },
    });
    assert.equal(headers["X-Session-ID"], undefined);
    assert.equal(headers["x-session-id"], "sess-custom");
    assert.equal(headers.Accept, undefined);
    assert.equal(headers.accept, "application/json");
    assert.equal(headers["X-Title"], undefined);
    assert.equal(headers["x-title"], "Override Title");
  });

  it("uses x-goog-api-key without Authorization when authStyle is google_api_key", () => {
    const headers = buildLlmRequestHeaders({
      url: "https://generativelanguage.googleapis.com/v1beta/models",
      apiKey: "AQ.test",
      authStyle: "google_api_key",
      accept: "application/json",
    });
    assert.equal(headers["x-goog-api-key"], "AQ.test");
    assert.equal(headers.Authorization, undefined);

    const overridden = buildLlmRequestHeaders({
      url: "https://generativelanguage.googleapis.com/v1beta/models",
      apiKey: "AQ.test",
      authStyle: "google_api_key",
      extraHeaders: { "X-Goog-Api-Key": "custom-key" },
    });
    assert.equal(overridden["x-goog-api-key"], undefined);
    assert.equal(overridden["X-Goog-Api-Key"], "custom-key");
  });

  it("uses x-api-key and anthropic-version without Authorization when authStyle is anthropic", () => {
    const headers = buildLlmRequestHeaders({
      url: "https://api.anthropic.com/v1/messages",
      apiKey: "sk-ant-test",
      authStyle: "anthropic",
      accept: "text/event-stream",
    });
    assert.equal(headers["x-api-key"], "sk-ant-test");
    assert.equal(headers["anthropic-version"], "2023-06-01");
    assert.equal(headers.Authorization, undefined);

    const overridden = buildLlmRequestHeaders({
      url: "https://api.anthropic.com/v1/messages",
      apiKey: "sk-ant-test",
      authStyle: "anthropic",
      extraHeaders: {
        "X-Api-Key": "custom-ant-key",
        "Anthropic-Version": "2026-01-01",
      },
    });
    assert.equal(overridden["x-api-key"], undefined);
    assert.equal(overridden["X-Api-Key"], "custom-ant-key");
    assert.equal(overridden["anthropic-version"], undefined);
    assert.equal(overridden["Anthropic-Version"], "2026-01-01");
  });

  it("resolves prompt cache key from explicit value or sessionId", () => {
    assert.equal(
      resolvePromptCacheKey("  explicit-key  ", { sessionId: "sess-1" }),
      "explicit-key",
    );
    assert.equal(
      resolvePromptCacheKey(undefined, { sessionId: "  sess-1  " }),
      "sess-1",
    );
    assert.equal(resolvePromptCacheKey(" ", { sessionId: " " }), undefined);
  });
});

describe("provider request header wiring", () => {
  it("sends X-Session-ID, Accept, and OpenRouter attribution headers on Responses requests", async () => {
    installLlmUserAgent("Larry Agent", "1.7.3");
    const seen: Record<string, string>[] = [];
    globalThis.fetch = (async (_url, init) => {
      seen.push(init?.headers as Record<string, string>);
      return Response.json({
        id: "resp_1",
        status: "completed",
        store: false,
        output: [
          {
            type: "message",
            id: "msg_1",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: "ok" }],
          },
        ],
      });
    }) as typeof fetch;

    const config = {
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-1",
      model: "openai/gpt-5",
      apiProtocol: "responses" as const,
    };

    for await (const _event of streamChatCompletion(config, {
      messages: [{ role: "user", content: "hi" }],
      meta: { sessionId: "sess-resp-stream" },
    })) {
    }
    await chatCompletionOnce(config, {
      messages: [{ role: "user", content: "hi" }],
      meta: { sessionId: "sess-resp-once" },
    });

    assert.equal(seen.length, 2);
    assert.equal(seen[0]!["X-Session-ID"], "sess-resp-stream");
    assert.equal(seen[0]!.Accept, "text/event-stream");
    assert.equal(seen[0]!["HTTP-Referer"], LLM_APP_SITE_URL);
    assert.equal(seen[0]!["X-Title"], "Larry Agent");

    assert.equal(seen[1]!["X-Session-ID"], "sess-resp-once");
    assert.equal(seen[1]!.Accept, "application/json");
    assert.equal(seen[1]!["HTTP-Referer"], LLM_APP_SITE_URL);
    assert.equal(seen[1]!["X-Title"], "Larry Agent");
  });

  it("sends User-Agent and Accept on provider file uploads", async () => {
    installLlmUserAgent("Larry Agent", "1.7.3");
    const dir = await mkdtemp(join(tmpdir(), "jellybot-header-upload-"));
    tmpDirs.push(dir);
    const imagePath = join(dir, "sample.png");
    await writeFile(imagePath, Buffer.from("png-bytes"));
    const draft = {
      kind: "image",
      path: imagePath,
      mimeType: "image/png",
    } as AttachmentDraft;

    let seenHeaders: Record<string, string> | undefined;
    const fetchFn = (async (_url: string | URL, init?: RequestInit) => {
      seenHeaders = init?.headers as Record<string, string>;
      return new Response(JSON.stringify({ id: "file-1" }), { status: 200 });
    }) as typeof fetch;

    const result = await uploadImageAttachmentsToProviderFiles({
      baseUrl: "https://api.moonshot.cn/v1",
      apiKey: "sk-kimi",
      attachments: [draft],
      fetchFn,
    });
    assert.equal(result.uploaded, 1);
    assert.equal(seenHeaders?.Authorization, "Bearer sk-kimi");
    assert.equal(seenHeaders?.Accept, "application/json");
    assert.match(seenHeaders?.["User-Agent"] ?? "", /^Larry-Agent\/1\.7\.3 /);
  });

  it("scopes inline completion X-Session-ID per session instead of a fixed literal", async () => {
    const seenHeaders: Record<string, string>[] = [];
    const seenKeys: unknown[] = [];
    globalThis.fetch = (async (_url, init) => {
      seenHeaders.push(init?.headers as Record<string, string>);
      seenKeys.push(
        (JSON.parse(String(init?.body)) as { prompt_cache_key?: unknown })
          .prompt_cache_key,
      );
      return new Response(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: "1;" }, finish_reason: "stop" }],
        })}\n\ndata: [DONE]\n\n`,
        { headers: { "Content-Type": "text/event-stream" } },
      );
    }) as typeof fetch;

    const client = {
      baseUrl: "https://inline.example/v1",
      apiKey: "k",
      model: "m",
    };

    await runInlineCompletion({
      client,
      prefix: "const x = ",
      suffix: "\n",
      languageId: "typescript",
      fileName: "a.ts",
      sessionId: "sess-editor-42",
    });
    await runInlineCompletion({
      client,
      prefix: "const y = ",
      suffix: "\n",
      languageId: "typescript",
      fileName: "b.ts",
    });

    assert.equal(seenHeaders[0]!["X-Session-ID"], "sess-editor-42:inline-completion");
    assert.equal(seenKeys[0], "sess-editor-42:inline-completion");
    assert.notEqual(seenHeaders[1]!["X-Session-ID"], "inline-completion");
    assert.match(
      seenHeaders[1]!["X-Session-ID"] ?? "",
      /^inline-completion:[0-9a-f-]{36}$/i,
    );
    assert.equal(seenKeys[1], seenHeaders[1]!["X-Session-ID"]);
  });

  it("sends OpenRouter attribution headers and Accept on Jev requests", async () => {
    installLlmUserAgent("Larry Agent", "1.7.3");
    let seenHeaders: Record<string, string> | undefined;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      seenHeaders = init?.headers as Record<string, string>;
      return new Response(
        JSON.stringify({
          model: "typesafe/jev-1.14",
          answers: { yes: { type: "noul", noul: 0.9 } },
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    await askJev(
      {
        baseUrl: "https://openrouter.ai/api",
        apiKey: "sk-or-jev",
        model: "typesafe/jev-1.14",
      },
      { state: "s", questions: { yes: { type: "noul", instructions: "Yes?" } } },
      { fetchImpl },
    );

    assert.equal(seenHeaders?.Accept, "application/json");
    assert.equal(seenHeaders?.["HTTP-Referer"], LLM_APP_SITE_URL);
    assert.equal(seenHeaders?.["X-Title"], "Larry Agent");
    assert.match(seenHeaders?.["User-Agent"] ?? "", /^Larry-Agent\/1\.7\.3 /);
  });
});
