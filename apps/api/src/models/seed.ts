import type { ModelCapabilities, ModelPricing } from "./models.schema.js";

/**
 * Model registry seed. Source: Anthropic docs, "Models overview" and "Pricing"
 * (platform.claude.com/docs/en/about-claude/models/overview and .../pricing), read 2 Dec 2026.
 * Prices are USD per million tokens. Update this file when Anthropic changes models or prices;
 * rows an admin edited in the database (source = "admin") are left alone.
 */
export interface SeedModel {
  provider: string;
  modelId: string;
  displayName: string;
  contextWindow: number;
  maxOutputTokens: number;
  pricing: ModelPricing;
  capabilities: ModelCapabilities;
}

const base = { tools: true, structuredOutputs: true, vision: true };

export const SEED_MODELS: SeedModel[] = [
  {
    provider: "anthropic",
    modelId: "claude-haiku-5-5",
    displayName: "Claude Haiku 5.5",
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    pricing: {
      inputPerMTok: 0.1,
      outputPerMTok: 0.5,
      cacheWrite5mPerMTok: 0.125,
      cacheReadPerMTok: 0.01,
      longContext: {
        thresholdTokens: 100_000,
        inputPerMTok: 0.5,
        outputPerMTok: 2.5,
        cacheWrite5mPerMTok: 0.625,
        cacheReadPerMTok: 0.05,
      },
    },
    capabilities: { ...base, thinkingAlwaysOn: false, defaultEffort: "medium" },
  },
  {
    provider: "anthropic",
    modelId: "claude-sonnet-5-5",
    displayName: "Claude Sonnet 5.5",
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    pricing: {
      inputPerMTok: 2,
      outputPerMTok: 10,
      cacheWrite5mPerMTok: 2.5,
      cacheReadPerMTok: 0.1,
    },
    // Thinking cannot be disabled on Sonnet 5.5 (Models API: thinking.types.disabled = false).
    capabilities: { ...base, thinkingAlwaysOn: true, defaultEffort: "high" },
  },
  {
    provider: "anthropic",
    modelId: "claude-opus-5-5",
    displayName: "Claude Opus 5.5",
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    pricing: { inputPerMTok: 4, outputPerMTok: 20, cacheWrite5mPerMTok: 5, cacheReadPerMTok: 0.2 },
    capabilities: { ...base, thinkingAlwaysOn: true, defaultEffort: "medium" },
  },
  {
    provider: "anthropic",
    modelId: "claude-fable-5-2",
    displayName: "Claude Fable 5.2",
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    pricing: { inputPerMTok: 8, outputPerMTok: 40, cacheWrite5mPerMTok: 10, cacheReadPerMTok: 0.2 },
    capabilities: { ...base, thinkingAlwaysOn: true, defaultEffort: "high" },
  },
];

/** Platform default tier policy (plan doc, Section 4). Organisations can override each tier. */
export const DEFAULT_TIER_POLICIES: Array<{
  tier: 1 | 2 | 3 | 4;
  models: string[];
  effort: "low" | "medium" | "high" | "max";
}> = [
  { tier: 1, models: ["anthropic/claude-haiku-5-5"], effort: "low" },
  {
    tier: 2,
    models: ["anthropic/claude-sonnet-5-5", "anthropic/claude-opus-5-5"],
    effort: "medium",
  },
  { tier: 3, models: ["anthropic/claude-opus-5-5", "anthropic/claude-fable-5-2"], effort: "high" },
  { tier: 4, models: ["anthropic/claude-fable-5-2", "anthropic/claude-opus-5-5"], effort: "high" },
];
