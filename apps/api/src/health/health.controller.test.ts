import { describe, expect, it } from "vitest";
import { HealthController } from "./health.controller.js";

describe("HealthController", () => {
  it("reports ok and uses the shared domain package", () => {
    const result = new HealthController().check();
    expect(result.status).toBe("ok");
    expect(result.autonomyModes).toContain("supervised");
  });
});
