/**
 * Public list prices (USD per 1M tokens) used to turn token counters into a
 * cost estimate. Rules match on the model id only — JellyBot does not know the
 * provider's billing tier — so a hit is an estimate, and a miss returns null
 * rather than a made-up number.
 *
 * Anthropic-style prompt-cache writes are billed at 1.25x the input rate;
 * cached reads use the (much cheaper) cached input rate.
 */

export type ModelPricing = {
  /** Rule label, e.g. "claude-sonnet". */
  label: string;
  inputPerMTok: number;
  cachedInputPerMTok: number;
  outputPerMTok: number;
};

const CACHE_WRITE_MULTIPLIER = 1.25;

type PricingRule = ModelPricing & { match: RegExp };

const RULES: readonly PricingRule[] = [
  { match: /claude.*(opus|mythos)|(opus).*claude/, label: "claude-opus", inputPerMTok: 15, cachedInputPerMTok: 1.5, outputPerMTok: 75 },
  { match: /claude.*sonnet/, label: "claude-sonnet", inputPerMTok: 3, cachedInputPerMTok: 0.3, outputPerMTok: 15 },
  { match: /claude.*haiku/, label: "claude-haiku", inputPerMTok: 0.8, cachedInputPerMTok: 0.08, outputPerMTok: 4 },
  { match: /gpt-5.*(mini)/, label: "gpt-5-mini", inputPerMTok: 0.25, cachedInputPerMTok: 0.025, outputPerMTok: 2 },
  { match: /gpt-5.*(nano)/, label: "gpt-5-nano", inputPerMTok: 0.05, cachedInputPerMTok: 0.005, outputPerMTok: 0.4 },
  { match: /gpt-5/, label: "gpt-5", inputPerMTok: 1.25, cachedInputPerMTok: 0.125, outputPerMTok: 10 },
  { match: /gpt-4\.1-mini/, label: "gpt-4.1-mini", inputPerMTok: 0.4, cachedInputPerMTok: 0.1, outputPerMTok: 1.6 },
  { match: /gpt-4\.1-nano/, label: "gpt-4.1-nano", inputPerMTok: 0.1, cachedInputPerMTok: 0.025, outputPerMTok: 0.4 },
  { match: /gpt-4\.1/, label: "gpt-4.1", inputPerMTok: 2, cachedInputPerMTok: 0.5, outputPerMTok: 8 },
  { match: /gpt-4o-mini/, label: "gpt-4o-mini", inputPerMTok: 0.15, cachedInputPerMTok: 0.075, outputPerMTok: 0.6 },
  { match: /gpt-4o/, label: "gpt-4o", inputPerMTok: 2.5, cachedInputPerMTok: 1.25, outputPerMTok: 10 },
  { match: /o4-mini/, label: "o4-mini", inputPerMTok: 1.1, cachedInputPerMTok: 0.275, outputPerMTok: 4.4 },
  { match: /o3-mini/, label: "o3-mini", inputPerMTok: 1.1, cachedInputPerMTok: 0.55, outputPerMTok: 4.4 },
  { match: /(^|[^a-z0-9])o3([^a-z0-9]|$)/, label: "o3", inputPerMTok: 2, cachedInputPerMTok: 0.5, outputPerMTok: 8 },
  { match: /gemini-2\.5-pro/, label: "gemini-2.5-pro", inputPerMTok: 1.25, cachedInputPerMTok: 0.31, outputPerMTok: 10 },
  { match: /gemini-2\.5-flash-lite/, label: "gemini-2.5-flash-lite", inputPerMTok: 0.1, cachedInputPerMTok: 0.025, outputPerMTok: 0.4 },
  { match: /gemini-2\.5-flash/, label: "gemini-2.5-flash", inputPerMTok: 0.3, cachedInputPerMTok: 0.075, outputPerMTok: 2.5 },
  { match: /deepseek.*(reasoner|r1)/, label: "deepseek-reasoner", inputPerMTok: 0.28, cachedInputPerMTok: 0.028, outputPerMTok: 0.42 },
  { match: /deepseek/, label: "deepseek-chat", inputPerMTok: 0.28, cachedInputPerMTok: 0.028, outputPerMTok: 0.42 },
  { match: /kimi.*k2|k2.*kimi/, label: "kimi-k2", inputPerMTok: 0.6, cachedInputPerMTok: 0.15, outputPerMTok: 2.5 },
  { match: /glm-4\.[56]|glm-4\.5/, label: "glm-4.x", inputPerMTok: 0.6, cachedInputPerMTok: 0.11, outputPerMTok: 2.2 },
  { match: /grok-4/, label: "grok-4", inputPerMTok: 3, cachedInputPerMTok: 0.75, outputPerMTok: 15 },
  { match: /mistral-large/, label: "mistral-large", inputPerMTok: 2, cachedInputPerMTok: 0.5, outputPerMTok: 6 },
];

export function pricingForModel(model: string | undefined): ModelPricing | null {
  const id = (model ?? "").trim().toLowerCase();
  if (!id) return null;
  for (const rule of RULES) {
    if (rule.match.test(id)) {
      return {
        label: rule.label,
        inputPerMTok: rule.inputPerMTok,
        cachedInputPerMTok: rule.cachedInputPerMTok,
        outputPerMTok: rule.outputPerMTok,
      };
    }
  }
  return null;
}

export type TokenUsageForCost = {
  promptTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  completionTokens: number;
};

function perTok(count: number, perMTok: number): number {
  return (Math.max(0, count) / 1_000_000) * perMTok;
}

/**
 * USD estimate for one request. `promptTokens` is the provider's total prompt
 * count, which already includes the cached part, so the cached slice is priced
 * separately instead of being counted twice.
 */
export function costOfTokens(
  pricing: ModelPricing | null,
  usage: TokenUsageForCost,
): number | null {
  if (!pricing) return null;
  const cached = Math.max(0, usage.cachedTokens);
  const cacheWrite = Math.max(0, usage.cacheWriteTokens);
  const freshInput = Math.max(0, usage.promptTokens - cached - cacheWrite);
  const usd =
    perTok(freshInput, pricing.inputPerMTok) +
    perTok(cached, pricing.cachedInputPerMTok) +
    perTok(cacheWrite, pricing.inputPerMTok * CACHE_WRITE_MULTIPLIER) +
    perTok(usage.completionTokens, pricing.outputPerMTok);
  if (!Number.isFinite(usd)) return null;
  return usd;
}
