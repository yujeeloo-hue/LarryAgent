import type { Message } from "../../../../session/types.js";
import {
  isCompactionMessage,
  messagesToOpenAi,
} from "../../messagesToOpenAi.js";
import type { UserPromptCacheOptions } from "../../userPromptCache.js";
import {
  splitConversationTurns,
  splitTurnModelIterations,
} from "../../conversationTurns.js";
import { estimateTokensForMessages } from "../../../estimateTokens.js";
import {
  DEFAULT_ITERATION_PROTECT_RAW_ITERATION_COUNT,
  DEFAULT_ITERATION_PROTECT_TOKEN_RATIO,
} from "../../../../settings/types.js";

export type ProtectIterationShell = {
  age: number;
  chronoIndex: number;
  userPrefix: Message[];
  messages: Message[];
};

export type ProtectIteration = ProtectIterationShell & {
  tokens: number;
};

export type ProtectWalkResult = {
  protectedIterations: ProtectIteration[];
  boundary?: ProtectIteration;
  protectedTokens: number;
  protectBudget: number;
  rawIterationCount: number;
  allRounds?: ProtectIterationShell[];
};

export type ProtectEstimateOptions = {
  reasoningScope?: string;
  userPromptCache?: UserPromptCacheOptions;
};

export function estimateProtectIterationTokens(
  round: Pick<ProtectIterationShell, "userPrefix" | "messages">,
  options?: ProtectEstimateOptions,
): number {
  const wire = messagesToOpenAi(
    [...round.userPrefix, ...round.messages],
    options?.reasoningScope !== undefined || options?.userPromptCache !== undefined
      ? {
          ...(options.reasoningScope !== undefined ? { reasoningScope: options.reasoningScope } : {}),
          ...(options.userPromptCache !== undefined ? { userPromptCache: options.userPromptCache } : {}),
        }
      : undefined,
  );
  return estimateTokensForMessages(wire);
}

export function splitGlobalProtectIterationShells(
  messages: Message[],
): ProtectIterationShell[] {
  const turns = splitConversationTurns(messages);
  const chronoTurns = [...turns].sort((a, b) => b.age - a.age);

  const chronoIterations: Omit<ProtectIterationShell, "age">[] = [];
  const firstTurnStart = chronoTurns[0]?.startIndex ?? messages.length;
  const leading = messages
    .slice(0, firstTurnStart)
    .filter((m) => !isCompactionMessage(m));
  const segments = [
    ...(leading.some((m) => m.role === "assistant") ? [leading] : []),
    ...chronoTurns.map((turn) => turn.messages.filter((m) => !isCompactionMessage(m))),
  ];
  for (const filtered of segments) {
    const { userPrefix, iterations } = splitTurnModelIterations(filtered);
    if (iterations.length === 0) {
      if (userPrefix.length > 0) {
        chronoIterations.push({
          chronoIndex: chronoIterations.length,
          userPrefix,
          messages: [],
        });
      }
      continue;
    }
    const oldestFirst = [...iterations].sort((a, b) => b.age - a.age);
    for (let i = 0; i < oldestFirst.length; i += 1) {
      const round = oldestFirst[i]!;
      const attachUser = i === 0 ? userPrefix : [];
      chronoIterations.push({
        chronoIndex: chronoIterations.length,
        userPrefix: attachUser,
        messages: round.messages,
      });
    }
  }

  const newestFirst = [...chronoIterations].reverse();
  return newestFirst.map((round, index) => ({
    ...round,
    age: index + 1,
  }));
}

export function splitGlobalProtectIterations(
  messages: Message[],
  options?: ProtectEstimateOptions,
): ProtectIteration[] {
  return splitGlobalProtectIterationShells(messages).map((round) => ({
    ...round,
    tokens: estimateProtectIterationTokens(round, options),
  }));
}

export function walkProtectBoundary(
  messages: Message[],
  options: {
    contextLimitTokens: number;
    rawIterationCount?: number;
    tokenRatio?: number;
  } & ProtectEstimateOptions,
): ProtectWalkResult {
  const requestedRawCount = Math.floor(
    options.rawIterationCount ?? DEFAULT_ITERATION_PROTECT_RAW_ITERATION_COUNT,
  );
  const allowZeroProtect = requestedRawCount <= 0;
  const rawIterationCount = allowZeroProtect ? 0 : requestedRawCount;
  const tokenRatio =
    options.tokenRatio ?? DEFAULT_ITERATION_PROTECT_TOKEN_RATIO;
  const protectBudget = Math.floor(options.contextLimitTokens * tokenRatio);
  const estimateOptions =
    options.reasoningScope !== undefined || options.userPromptCache !== undefined
      ? {
          ...(options.reasoningScope !== undefined ? { reasoningScope: options.reasoningScope } : {}),
          ...(options.userPromptCache !== undefined ? { userPromptCache: options.userPromptCache } : {}),
        }
      : undefined;
  const shells = splitGlobalProtectIterationShells(messages);

  const protectedIterations: ProtectIteration[] = [];
  let protectedTokens = 0;
  let boundary: ProtectIteration | undefined;

  for (const shell of shells) {
    const tokens = estimateProtectIterationTokens(shell, estimateOptions);
    const round: ProtectIteration = { ...shell, tokens };
    // Always protect an active/unconsumed newest iteration (age === 1) — either an
    // unanswered user prompt (messages.length === 0) or a round carrying fresh tool
    // outputs awaiting the model's next step — so freshly returned tool results are
    // never summarized away before the model sees them. Completed text-only turns
    // still honor tight protectBudget overrides (e.g. manual `/compact` with a tiny
    // protectTokenRatio), and explicit zero-protect (/end) folds everything.
    const isPendingForModel =
      round.messages.length === 0 ||
      round.messages.some((m) => m.role === "tool");
    const mustKeepNewest =
      !allowZeroProtect &&
      round.age === 1 &&
      protectBudget > 0 &&
      isPendingForModel;
    const inNewestN = round.age <= rawIterationCount;
    const nextCum = protectedTokens + round.tokens;
    if (mustKeepNewest || (inNewestN && nextCum < protectBudget)) {
      protectedIterations.push(round);
      protectedTokens = nextCum;
      continue;
    }
    boundary = round;
    break;
  }

  return {
    protectedIterations,
    ...(boundary ? { boundary } : {}),
    protectedTokens,
    protectBudget,
    rawIterationCount,
    allRounds: shells,
  };
}

export function iterationAllMessages(round: Pick<ProtectIterationShell, "userPrefix" | "messages">): Message[] {
  return [...round.userPrefix, ...round.messages];
}

export function lastMessageId(round: Pick<ProtectIterationShell, "userPrefix" | "messages">): string | undefined {
  const all = iterationAllMessages(round);
  return all[all.length - 1]?.id;
}

export function firstMessageId(round: Pick<ProtectIterationShell, "userPrefix" | "messages">): string | undefined {
  const all = iterationAllMessages(round);
  return all[0]?.id;
}
