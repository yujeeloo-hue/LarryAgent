import { systemOneEndpoint } from "../../apiProtocol.js";
import {
  DecisionError,
  type DecisionClientConfig,
  type DecisionProtocolAdapter,
  type DecisionRequest,
  type DecisionWireRequest,
  type DecisionWireResponse,
} from "../types.js";

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseSystemOneErrorDetail(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as {
      error?: { message?: unknown } | string;
      message?: unknown;
      detail?: unknown;
    };
    if (typeof parsed.error === "string") return parsed.error;
    if (parsed.error && typeof parsed.error.message === "string") {
      return parsed.error.message;
    }
    if (typeof parsed.message === "string") return parsed.message;
    if (typeof parsed.detail === "string") return parsed.detail;
  } catch {
    return raw.slice(0, 200);
  }
  return "";
}

export const systemOneDecisionAdapter: DecisionProtocolAdapter = {
  id: "systemone",
  label: "System One",
  buildRequest(
    client: DecisionClientConfig,
    request: DecisionRequest,
  ): DecisionWireRequest {
    return {
      endpoint: systemOneEndpoint(client.baseUrl),
      authStyle: "bearer",
      body: JSON.stringify({
        model: client.model,
        state: request.state,
        questions: request.questions,
      }),
    };
  },
  parseResponse(raw: string, client: DecisionClientConfig): DecisionWireResponse {
    let parsed: {
      model?: unknown;
      answers?: Record<string, unknown>;
      usage?: { input_tokens?: unknown; total_input_tokens?: unknown };
    };
    try {
      parsed = JSON.parse(raw) as typeof parsed;
    } catch {
      throw new DecisionError("Decision model returned a response that is not JSON");
    }
    const inputTokens =
      finite(parsed.usage?.input_tokens) ??
      finite(parsed.usage?.total_input_tokens);
    return {
      model: typeof parsed.model === "string" ? parsed.model : client.model,
      ...(parsed.answers && typeof parsed.answers === "object"
        ? { rawAnswers: parsed.answers }
        : {}),
      ...(inputTokens !== undefined ? { inputTokens } : {}),
    };
  },
  parseErrorDetail: parseSystemOneErrorDetail,
};
