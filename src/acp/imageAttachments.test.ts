import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import type { StreamEvent } from "../llm/streamEvents.js";
import type { Session } from "../session/types.js";
import { AcpStdioClient, normalizeAcpSessionUpdate } from "./acpClient.js";
import { CodexAppServerClient } from "./codexAppServerClient.js";
import { AcpTurnEventMapper } from "./eventMapper.js";
import type { AcpNormalizedUpdate } from "./types.js";

describe("ACP & Codex image generation wiring", () => {
  it("classifies image resource_link/resource with missing or generic mimeType and parses rawOutput", () => {
    const linkUpdate = normalizeAcpSessionUpdate({
      sessionId: "s-1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-link",
        title: "Generate Image",
        status: "completed",
        content: [
          {
            type: "resource_link",
            uri: "file:///repo/out/hero.webp",
            mimeType: "application/octet-stream",
            name: "hero.webp",
          },
        ],
      },
    });
    assert.ok(linkUpdate && linkUpdate.kind === "tool_call_update");
    assert.equal(linkUpdate.attachments?.length, 1);
    assert.equal(linkUpdate.attachments?.[0]?.kind, "image");
    assert.equal(linkUpdate.attachments?.[0]?.mimeType, "image/webp");

    const rawOutObj = normalizeAcpSessionUpdate({
      sessionId: "s-1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-raw",
        title: "generate_image",
        status: "completed",
        rawOutput: {
          savedPath: "/repo/.jellybot/generated/cat.png",
        },
      },
    });
    assert.ok(rawOutObj && rawOutObj.kind === "tool_call_update");
    assert.equal(rawOutObj.attachments?.length, 1);
    assert.equal(rawOutObj.attachments?.[0]?.kind, "image");
    assert.equal(rawOutObj.attachments?.[0]?.uri, "file:///repo/.jellybot/generated/cat.png");

    const rawOutText = normalizeAcpSessionUpdate({
      sessionId: "s-1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-text",
        title: "generate_image",
        status: "completed",
        rawOutput: "Generated image saved to /repo/out/dog.png (1024 bytes, image/png).",
      },
    });
    assert.ok(rawOutText && rawOutText.kind === "tool_call_update");
    assert.equal(rawOutText.attachments?.[0]?.uri, "file:///repo/out/dog.png");

    const nestedMcp = normalizeAcpSessionUpdate({
      sessionId: "s-1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-mcp",
        title: "render_diagram",
        status: "completed",
        rawOutput: {
          content: [{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }],
        },
      },
    });
    assert.ok(nestedMcp && nestedMcp.kind === "tool_call_update");
    assert.equal(nestedMcp.attachments?.[0]?.kind, "image");
    assert.ok(nestedMcp.attachments?.[0]?.uri.startsWith("data:image/png;base64,"));

    const nonImage = normalizeAcpSessionUpdate({
      sessionId: "s-1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-ts",
        kind: "read",
        title: "Read image_gen.ts",
        status: "completed",
        rawOutput: { path: "/repo/src/image_gen.ts" },
      },
    });
    assert.ok(nonImage && nonImage.kind === "tool_call_update");
    assert.equal(nonImage.attachments, undefined);
  });

  it("maps Antigravity generate_image without duplicate assistant chips and streams attachments live", () => {
    const messages: Session["messages"] = [];
    const events: StreamEvent[] = [];
    const mapper = new AcpTurnEventMapper(messages, {
      onStreamEvent: (e) => events.push(e),
    });

    // 1) tool_call with Antigravity-style title maps to generate_image
    mapper.apply(
      normalizeAcpSessionUpdate({
        sessionId: "s-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "agy-gen-1",
          title: "Generate Image",
          status: "in_progress",
          rawInput: { prompt: "A neon fox" },
        },
      })!,
    );
    const startEv = events.find((e) => e.type === "tool_call");
    assert.ok(startEv && startEv.type === "tool_call");
    assert.equal(startEv.name, "generate_image");
    const progEv = events.find((e) => e.type === "progress");
    assert.equal(progEv?.type === "progress" ? progEv.text : "", "Generating image…");

    // 2) tool_call_update omits title, supplies same image via both locations and content
    mapper.apply(
      normalizeAcpSessionUpdate({
        sessionId: "s-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "agy-gen-1",
          status: "completed",
          locations: [{ path: "/repo/out/fox.png" }],
          content: [
            {
              type: "resource_link",
              uri: "file:///repo/out/fox.png",
              name: "fox.png",
              mimeType: "image/png",
            },
          ],
        },
      })!,
    );
    const finEv = events.find((e) => e.type === "tool_finished");
    assert.ok(finEv && finEv.type === "tool_finished");
    assert.equal(finEv.name, "generate_image");
    const finAtts = finEv.toolResult?.content.filter((c) => c.type === "attachment") ?? [];
    assert.equal(finAtts.length, 1);
    assert.equal(finAtts[0]?.type === "attachment" ? finAtts[0].uri : "", "file:///repo/out/fox.png");

    // Must NOT duplicate as standalone assistant attachment part
    const assistantAtts = messages
      .flatMap((m) => (m.role === "assistant" ? m.parts : []))
      .filter((p) => p.type === "attachment");
    assert.equal(assistantAtts.length, 0);

    // 3) Read tool titled "Read image_gen.ts" stays read_file
    mapper.apply(
      normalizeAcpSessionUpdate({
        sessionId: "s-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc-read",
          kind: "read",
          title: "Read image_gen.ts",
          status: "in_progress",
        },
      })!,
    );
    const readEv = events.find((e) => e.type === "tool_call" && e.id === "tc-read");
    assert.equal(readEv?.type === "tool_call" ? readEv.name : "", "read_file");

    // 4) Non-image-card tool returning an image emits live attachment event
    mapper.apply(
      normalizeAcpSessionUpdate({
        sessionId: "s-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc-shot",
          title: "Screenshot",
          status: "completed",
          content: [
            {
              type: "content",
              content: { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
            },
          ],
        },
      })!,
    );
    const liveAttEvents = events.filter((e) => e.type === "attachment");
    assert.equal(liveAttEvents.length, 1);

    // 5) user_message_chunk attachments do NOT emit live assistant attachment events
    mapper.apply(
      normalizeAcpSessionUpdate({
        sessionId: "s-1",
        update: {
          sessionUpdate: "user_message_chunk",
          content: { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
        },
      })!,
    );
    assert.equal(events.filter((e) => e.type === "attachment").length, 1);

    // 6) agent_message_chunk image emits live attachment event
    mapper.apply(
      normalizeAcpSessionUpdate({
        sessionId: "s-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "image", data: "/9j/4AAQ", mimeType: "image/jpeg" },
        },
      })!,
    );
    assert.equal(events.filter((e) => e.type === "attachment").length, 2);
  });

  it("extracts Codex imageGeneration, imageView, and mcpToolCall image results", async () => {
    const c2s = new PassThrough();
    const s2c = new PassThrough();
    const client = new CodexAppServerClient({ input: s2c, output: c2s });
    const updates: AcpNormalizedUpdate[] = [];
    client.onUpdate((u) => updates.push(u));

    let buf = "";
    c2s.setEncoding("utf8");
    c2s.on("data", (chunk: string) => {
      buf += chunk;
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const msg = JSON.parse(buf.slice(0, nl)) as { id?: number; method?: string };
        buf = buf.slice(nl + 1);
        if (msg.method === "initialize") {
          s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { userAgent: "codex-test" } }) + "\n");
        } else if (msg.method === "model/list") {
          s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { data: [] } }) + "\n");
        } else if (msg.method === "account/read") {
          s2c.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { requiresOpenaiAuth: false } }) + "\n");
        } else if (msg.method === "thread/resume") {
          s2c.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                thread: {
                  id: "th-img",
                  turns: [
                    {
                      items: [
                        {
                          type: "userMessage",
                          content: [{ type: "text", text: "draw" }, { type: "localImage", path: "/repo/ref.png" }],
                        },
                        {
                          type: "imageGeneration",
                          id: "ig-path",
                          status: "completed",
                          savedPath: "/repo/out/saved.png",
                          result: "iVBORw0KGgo=",
                          revisedPrompt: "A fox",
                        },
                        {
                          type: "imageGeneration",
                          id: "ig-b64",
                          status: "completed",
                          result: "UklGRg==",
                        },
                        {
                          type: "imageView",
                          id: "iv-1",
                          path: "/repo/out/view.jpg",
                        },
                        {
                          type: "mcpToolCall",
                          id: "mcp-1",
                          tool: "generate_banner",
                          status: "completed",
                          arguments: { prompt: "banner" },
                          result: {
                            content: [
                              { type: "text", text: "done" },
                              { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
                            ],
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            }) + "\n",
          );
        }
        nl = buf.indexOf("\n");
      }
    });

    await client.initialize();
    await client.loadSession("th-img", "/repo", [], { replayHistory: true });

    const userMsg = updates.find((u) => u.kind === "user_message_chunk");
    assert.ok(userMsg && userMsg.kind === "user_message_chunk");
    assert.equal(userMsg.attachments?.[0]?.uri, "file:///repo/ref.png");

    const igPath = updates.find((u) => u.kind === "tool_call_update" && u.toolCallId === "ig-path");
    assert.ok(igPath && igPath.kind === "tool_call_update");
    assert.equal(igPath.toolKind, "image_gen");
    assert.equal(igPath.attachments?.[0]?.uri, "file:///repo/out/saved.png");

    const igB64 = updates.find((u) => u.kind === "tool_call_update" && u.toolCallId === "ig-b64");
    assert.ok(igB64 && igB64.kind === "tool_call_update");
    assert.equal(igB64.attachments?.[0]?.mimeType, "image/webp");
    assert.ok(igB64.attachments?.[0]?.uri.startsWith("data:image/webp;base64,"));

    const iv = updates.find((u) => u.kind === "tool_call_update" && u.toolCallId === "iv-1");
    assert.ok(iv && iv.kind === "tool_call_update");
    assert.equal(iv.toolKind, "image_view");
    assert.equal(iv.attachments?.[0]?.uri, "file:///repo/out/view.jpg");

    const mcp = updates.find((u) => u.kind === "tool_call_update" && u.toolCallId === "mcp-1");
    assert.ok(mcp && mcp.kind === "tool_call_update");
    assert.equal(mcp.textOutput, "done");
    assert.equal(mcp.attachments?.[0]?.kind, "image");
    assert.ok(mcp.attachments?.[0]?.uri.startsWith("data:image/png;base64,"));

    await client.close();
  });

  it("re-emits tool_finished when an ACP image attachment arrives after terminal status", () => {
    const messages: Session["messages"] = [];
    const events: StreamEvent[] = [];
    const mapper = new AcpTurnEventMapper(messages, {
      onStreamEvent: (e) => events.push(e),
    });

    mapper.apply(
      normalizeAcpSessionUpdate({
        sessionId: "s-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "late-img",
          title: "generate_image",
          status: "completed",
        },
      })!,
    );
    mapper.apply(
      normalizeAcpSessionUpdate({
        sessionId: "s-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "late-img",
          content: [
            { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
          ],
        },
      })!,
    );
    const finEvents = events.filter((e) => e.type === "tool_finished");
    assert.equal(finEvents.length, 2);
    const lastFin = finEvents[1]!;
    assert.ok(lastFin.type === "tool_finished");
    assert.equal(
      lastFin.toolResult?.content.filter((c) => c.type === "attachment").length,
      1,
    );
  });

  it("keeps AcpStdioClient import clean for consumers", () => {
    assert.equal(typeof AcpStdioClient, "function");
  });
});
