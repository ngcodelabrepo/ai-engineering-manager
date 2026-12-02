import { describe, expect, it } from "vitest";
import { projectPlanner } from "../agents/roles/planner.js";
import { stripPlatformKeys } from "./anthropic.provider.js";
import { exampleFor } from "./provider.js";

describe("platform-only schema keys", () => {
  it("are removed, at every depth, before a schema goes to Anthropic", () => {
    const sent = JSON.stringify(stripPlatformKeys(projectPlanner.outputSchema));
    expect(sent).not.toContain("x-aiem-");
    expect(stripPlatformKeys({ a: [{ "x-aiem-example": 1, type: "string" }] })).toEqual({
      a: [{ type: "string" }],
    });
  });

  it("give the fake model a realistic answer", () => {
    const plan = exampleFor(projectPlanner.outputSchema) as { tickets: { key: string }[] };
    expect(plan.tickets.map((t) => t.key)).toEqual(["T-1", "T-2", "T-3"]);
  });
});
