import type {
  DecisionApiProtocol,
  ResolvedDecisionApiProtocol,
} from "../apiProtocol.js";
import type { LlmAuthStyle } from "../requestHeaders.js";

export type DecisionClientConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  apiProtocol?: DecisionApiProtocol;
  timeoutMs?: number;
};

export type DecisionChoiceQuestion = {
  type: "choice";
  instructions: string;
  criteria: Record<string, string | null>;
};

export type DecisionNoulQuestion = {
  type: "noul";
  instructions: string;
  criteria?: { true: string; false: string };
};

export type DecisionScoreQuestion = {
  type: "score";
  instructions: string;
  criteria: readonly string[];
};

export type DecisionQuestion =
  | DecisionChoiceQuestion
  | DecisionNoulQuestion
  | DecisionScoreQuestion;

export type DecisionChoiceAnswer = {
  type: "choice";
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
};

export type DecisionNoulAnswer = {
  type: "noul";
  noul: number;
  confidence?: number;
};

export type DecisionScoreAnswer = {
  type: "score";
  score: number;
  probabilities: Record<string, number>;
  legend: Record<string, string>;
  confidence: number;
};

export type DecisionAnswer =
  | DecisionChoiceAnswer
  | DecisionNoulAnswer
  | DecisionScoreAnswer;

export type DecisionAnswers<Q extends Record<string, DecisionQuestion>> = {
  [K in keyof Q]?: Q[K] extends DecisionChoiceQuestion
    ? DecisionChoiceAnswer
    : Q[K] extends DecisionScoreQuestion
      ? DecisionScoreAnswer
      : DecisionNoulAnswer;
};

export type DecisionResult<Q extends Record<string, DecisionQuestion>> = {
  model: string;
  protocol: ResolvedDecisionApiProtocol;
  answers: DecisionAnswers<Q>;
  elapsedMs: number;
  inputTokens?: number;
};

export type DecisionInputContent =
  | { type: "text"; text: string }
  | {
      type: "image";
      data?: string;
      uri?: string;
      mime_type: string;
      resolution?: "low" | "medium" | "high" | "ultra_high";
    }
  | {
      type: "audio";
      data?: string;
      uri?: string;
      mime_type: string;
    }
  | {
      type: "video";
      data?: string;
      uri?: string;
      mime_type: string;
      resolution?: "low" | "medium" | "high";
    }
  | {
      type: "document";
      data?: string;
      uri?: string;
      mime_type: string;
      resolution?: "low" | "medium" | "high";
    };

export type DecisionRequest<
  Q extends Record<string, DecisionQuestion> = Record<string, DecisionQuestion>,
> = {
  state: unknown;
  questions: Q;
};

export type DecisionRequestOptions = {
  signal?: AbortSignal;
  purpose?: string;
  fetchImpl?: typeof fetch;
};

export type DecisionWireRequest = {
  endpoint: string;
  authStyle: LlmAuthStyle;
  body: string;
  extraHeaders?: Record<string, string>;
};

export type DecisionWireResponse = {
  model?: string;
  rawAnswers?: Record<string, unknown>;
  inputTokens?: number;
  blockedReason?: string;
};

export interface DecisionProtocolAdapter {
  readonly id: ResolvedDecisionApiProtocol;
  readonly label: string;
  buildRequest(
    client: DecisionClientConfig,
    request: DecisionRequest,
  ): DecisionWireRequest;
  parseResponse(
    raw: string,
    client: DecisionClientConfig,
  ): DecisionWireResponse;
  parseErrorDetail(raw: string): string;
}

export class DecisionError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "DecisionError";
  }
}
