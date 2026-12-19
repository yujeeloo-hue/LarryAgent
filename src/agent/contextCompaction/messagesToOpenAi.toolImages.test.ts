import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Message, ToolResultContentPart } from "../../session/types.js";

const S3_URL = "https://bucket.s3.us-east-1.amazonaws.com/j/a.png";

function toolMessage(content: ToolResultContentPart[]): Message {
  return {
    id: "t1",
    role: "tool",
    toolCallId: "call_1",
    createdAt: 0,
    parts: [
      {
        type: "tool_result",
        toolCallId: "call_1",
        content,
        returnCode: 0,
      },
    ],
  };
}

const directContent: ToolResultContentPart[] = [
  {
    type: "text",
    text: '[Image "a.png" at absolute path "/tmp/a.png" attached in this tool result. Analyze the attached image directly.]',
  },
  {
    type: "attachment",
    kind: "image",
    uri: "/tmp/a.png",
    mimeType: "image/png",
    name: "a.png",
    s3: { url: S3_URL, key: "j/a.png" },
  },
];

describe("messagesToOpenAi toolRoleImages option", () => {
  it("toolRoleImages renders the tool content as [text, image_url] with the S3 URL", async () => {
    const { messagesToOpenAi } = await import("./messagesToOpenAi.js");
    const out = messagesToOpenAi([toolMessage(directContent)], {
      toolRoleImages: true,
    });
    const content = out[0]!.content;
    assert.ok(Array.isArray(content), "content should be a parts array");
    const textPart = content.find((p: { type: string }) => p.type === "text") as
      | { text: string }
      | undefined;
    assert.match(textPart?.text ?? "", /attached in this tool result/);
    assert.ok(!JSON.stringify(textPart?.text).includes("read_image"));
    const imageUrlPart = content.find(
      (p: { type: string }) => p.type === "image_url",
    ) as { image_url: { url: string } } | undefined;
    assert.equal(imageUrlPart?.image_url.url, S3_URL);
  });

  it("without the flag the tool content stays a plain string (stub path)", async () => {
    const { messagesToOpenAi } = await import("./messagesToOpenAi.js");
    const out = messagesToOpenAi([toolMessage(directContent)]);
    const content = out[0]!.content;
    assert.equal(typeof content, "string");
    assert.ok(!(content as string).includes("image_url"));
  });

  it("attachments without an s3 url keep the string form", async () => {
    const { messagesToOpenAi } = await import("./messagesToOpenAi.js");
    const out = messagesToOpenAi(
      [
        toolMessage([
          { type: "text", text: "Displayed /tmp/b.png" },
          {
            type: "attachment",
            kind: "image",
            uri: "/tmp/b.png",
            mimeType: "image/png",
            name: "b.png",
          },
        ]),
      ],
      { toolRoleImages: true },
    );
    assert.equal(typeof out[0]!.content, "string");
  });

  it("SVG attachments never become image_url parts", async () => {
    const { messagesToOpenAi } = await import("./messagesToOpenAi.js");
    const out = messagesToOpenAi(
      [
        toolMessage([
          { type: "text", text: "shown" },
          {
            type: "attachment",
            kind: "image",
            uri: "/tmp/c.svg",
            mimeType: "image/svg+xml",
            name: "c.svg",
            s3: { url: "https://bucket.example/c.svg", key: "c.svg" },
          },
        ]),
      ],
      { toolRoleImages: true },
    );
    const content = out[0]!.content;
    assert.equal(typeof content, "string");
    assert.ok(!(content as string).includes("image_url"));
  });

  it("retains only the latest 3 desktop tool screenshots while keeping read_image attachments intact", async () => {
    const { messagesToOpenAi } = await import("./messagesToOpenAi.js");
    const pair = (
      id: string,
      toolName: string,
      url: string,
      viaBridge?: string,
    ): Message[] => [
      {
        id: `a_${id}`,
        role: "assistant",
        createdAt: 0,
        parts: [
          {
            type: "tool_call",
            id,
            name: viaBridge ? "tool_call" : toolName,
            arguments: viaBridge ? { name: viaBridge, arguments: {} } : {},
            argumentsRaw: JSON.stringify(
              viaBridge ? { name: viaBridge, arguments: {} } : {},
            ),
            status: "done",
          },
        ],
      },
      {
        id: `t_${id}`,
        role: "tool",
        toolCallId: id,
        createdAt: 0,
        parts: [
          {
            type: "tool_result",
            toolCallId: id,
            returnCode: 0,
            content: [
              { type: "text", text: `result ${id}` },
              {
                type: "attachment",
                kind: "image",
                uri: `/tmp/${id}.png`,
                mimeType: "image/png",
                name: `${id}.png`,
                s3: { url, key: `${id}.png` },
              },
            ],
          },
        ],
      },
    ];

    const history: Message[] = [
      ...pair("r1", "read_image", "https://example.invalid/read1.png"),
      ...pair("d1", "computer_screen", "https://example.invalid/d1.png"),
      ...pair("d2", "tool_call", "https://example.invalid/d2.png", "computer_batch"),
      ...pair("d3", "computer_mouse", "https://example.invalid/d3.png"),
      ...pair("d4", "computer_batch", "https://example.invalid/d4.png"),
      ...pair("d5", "computer_screen", "https://example.invalid/d5.png"),
    ];

    const out = messagesToOpenAi(history, { toolRoleImages: true });
    const byId = new Map(
      out
        .filter((m) => m.role === "tool" && m.tool_call_id)
        .map((m) => [m.tool_call_id!, m.content]),
    );

    assert.ok(Array.isArray(byId.get("r1")), "read_image should not be pruned by desktop frame window");
    assert.equal(typeof byId.get("d1"), "string", "oldest desktop frame should fold to text");
    assert.match(String(byId.get("d1")), /Earlier desktop screenshot/);
    assert.ok(!String(byId.get("d1")).includes("read_image"));
    assert.equal(typeof byId.get("d2"), "string", "bridged older desktop frame should fold to text");
    assert.ok(Array.isArray(byId.get("d3")), "3rd newest desktop frame should remain image_url");
    assert.ok(Array.isArray(byId.get("d4")), "2nd newest desktop frame should remain image_url");
    assert.ok(Array.isArray(byId.get("d5")), "newest desktop frame should remain image_url");
  });
});
