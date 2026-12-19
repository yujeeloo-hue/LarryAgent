import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { STEER_CONTINUATION_PART_ID, type Message } from "../session/types.js";
import {
  buildCausalJudgePrompt,
  looksLikeNegativeFollowUp,
  parseCausalJudgeReply,
} from "./causalJudge.js";

describe("causalJudge", () => {
  it("builds a structured prompt with trace, steers, follow-up, and skills", () => {
    const turnMessages: Message[] = [
      {
        id: "u1",
        role: "user",
        createdAt: 1,
        parts: [{ type: "text", text: "Deploy the release build" }],
      },
      {
        id: "a1",
        role: "assistant",
        createdAt: 2,
        parts: [
          {
            type: "tool_call",
            id: "c1",
            name: "run_shell",
            status: "error",
            arguments: { command: "npm run release --old-flag" },
            argumentsRaw: "{}",
          },
        ],
      },
      {
        id: "t1",
        role: "tool",
        toolCallId: "c1",
        createdAt: 3,
        parts: [
          {
            type: "tool_result",
            toolCallId: "c1",
            returnCode: 1,
            content: [{ type: "text", text: "unknown option --old-flag" }],
          },
        ],
      },
      {
        id: "s1",
        role: "user",
        createdAt: 4,
        parts: [
          {
            type: "text",
            id: STEER_CONTINUATION_PART_ID,
            text: "Use --new-flag instead",
          },
        ],
      },
      {
        id: "a2",
        role: "assistant",
        createdAt: 5,
        parts: [{ type: "text", text: "Release deployed." }],
      },
    ];

    const prompt = buildCausalJudgePrompt({
      turnMessages,
      outcome: "idle",
      userFollowUp: "不对，发错了分支",
      skills: [
        {
          id: "sk1",
          name: "release-deploy",
          description: "Deploy releases.",
          body: "Run `npm run release --old-flag`.",
        },
      ],
    });

    assert.match(prompt, /Deploy the release build/);
    assert.match(prompt, /User steers during turn:/);
    assert.match(prompt, /--old-flag/);
    assert.match(prompt, /Follow-up user message/);
    assert.match(prompt, /不对，发错了分支/);
    assert.match(prompt, /## release-deploy/);
  });

  it("parses valid and fenced JSON judgments and drops unknown verdicts", () => {
    assert.equal(parseCausalJudgeReply("not json"), null);
    const parsed = parseCausalJudgeReply(
      '```json\n{"judgments":[{"skill":"a","verdict":"helped","diagnosis":"clean run"},{"skill":"b","verdict":"bogus","diagnosis":"bad"},{"skill":"c","verdict":"irrelevant","diagnosis":"wrong domain"}]}\n```',
    );
    assert.deepEqual(parsed, [
      { skill: "a", verdict: "helped", diagnosis: "clean run" },
      { skill: "c", verdict: "irrelevant", diagnosis: "wrong domain" },
    ]);
  });

  it("detects Chinese and English negative follow-ups without matching neutral replies", () => {
    assert.equal(looksLikeNegativeFollowUp("不对，还是报错了"), true);
    assert.equal(looksLikeNegativeFollowUp("This still fails with exit code 1"), true);
    assert.equal(looksLikeNegativeFollowUp("改回去，不要用这个命令"), true);
    assert.equal(looksLikeNegativeFollowUp("Thanks! Now let's add unit tests."), false);
    assert.equal(looksLikeNegativeFollowUp("好的，继续下一步"), false);
    assert.equal(looksLikeNegativeFollowUp(""), false);
  });
});
