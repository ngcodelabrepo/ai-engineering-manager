import type { ModelPricing, PriceSheet } from "../models/models.schema.js";

export interface TokenUsage {
  /** Uncached input tokens. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

const PER = 1_000_000;

/** Long-context rates apply when the whole prompt (input + cache read + cache write) exceeds the threshold. */
export function sheetFor(pricing: ModelPricing, promptTokens: number): PriceSheet {
  if (pricing.longContext && promptTokens > pricing.longContext.thresholdTokens)
    return pricing.longContext;
  return pricing;
}

/** Actual cost in USD of a completed call (5-minute cache writes). */
export function costOf(pricing: ModelPricing, u: TokenUsage): number {
  const prompt = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens;
  const p = sheetFor(pricing, prompt);
  return (
    (u.inputTokens * p.inputPerMTok +
      u.outputTokens * p.outputPerMTok +
      u.cacheReadTokens * p.cacheReadPerMTok +
      u.cacheWriteTokens * p.cacheWrite5mPerMTok) /
    PER
  );
}

/**
 * Conservative prompt size before the call: about 3 characters per token (real text averages
 * closer to 4), so the reservation errs on the high side.
 */
export function estimatePromptTokens(chars: number): number {
  return Math.ceil(chars / 3) + 16;
}

/**
 * Worst-case input cost (every prompt token billed as a cache write, the dearest input rate),
 * and the output price that applies, for budget reservations.
 */
export function worstCase(pricing: ModelPricing, promptTokens: number) {
  const p = sheetFor(pricing, promptTokens);
  const inputRate = Math.max(p.inputPerMTok, p.cacheWrite5mPerMTok);
  return { inputUsd: (promptTokens * inputRate) / PER, outputPerToken: p.outputPerMTok / PER };
}
