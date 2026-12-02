import { describe, expect, it } from "vitest";
import { SEED_MODELS } from "../models/seed.js";
import { costOf, worstCase } from "./pricing.js";

const pricing = (id: string) => SEED_MODELS.find((m) => m.modelId === id)!.pricing;
const zero = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

describe("cost calculation from documented prices", () => {
  it("Opus 5.5: $4 in / $20 out per million", () => {
    expect(costOf(pricing("claude-opus-5-5"), { ...zero, inputTokens: 1_000_000 })).toBeCloseTo(4);
    expect(costOf(pricing("claude-opus-5-5"), { ...zero, outputTokens: 1_000_000 })).toBeCloseTo(
      20,
    );
  });

  it("charges cache reads and writes at their own rates", () => {
    const c = costOf(pricing("claude-opus-5-5"), {
      ...zero,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 1_000_000,
    });
    expect(c).toBeCloseTo(0.2 + 5);
  });

  it("Haiku 5.5 switches to long-context rates above 100K prompt tokens", () => {
    const h = pricing("claude-haiku-5-5");
    expect(costOf(h, { ...zero, inputTokens: 100_000, outputTokens: 1_000 })).toBeCloseTo(
      0.01 + 0.0005,
    );
    expect(
      costOf(h, { ...zero, inputTokens: 90_000, cacheReadTokens: 20_000, outputTokens: 1_000 }),
    ).toBeCloseTo(0.045 + 0.001 + 0.0025);
  });

  it("worst case bills input at the dearer of input and cache-write rates", () => {
    const w = worstCase(pricing("claude-fable-5-2"), 1_000_000);
    expect(w.inputUsd).toBeCloseTo(10);
    expect(w.outputPerToken * 1_000_000).toBeCloseTo(40);
  });
});
