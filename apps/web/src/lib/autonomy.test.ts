import { describe, expect, it } from "vitest";
import { describeAutonomyModes } from "./autonomy";

describe("describeAutonomyModes", () => {
  it("lists all three modes in order", () => {
    expect(describeAutonomyModes()).toBe("Supervised · Semi-autonomous · Autonomous");
  });
});
