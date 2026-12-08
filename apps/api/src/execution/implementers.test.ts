import { describe, expect, it } from "vitest";
import { ROLE_DEFINITIONS } from "../agents/roles/index.js";
import { DECISION_CATEGORIES } from "../agents/roles/architecture.js";
import { flutterDeveloper, implementerFor, softwareDeveloper } from "./implementers.js";

describe("implementer configurations (MC-5)", () => {
  it("assigns Flutter projects to the Flutter developer, others to the software developer", () => {
    expect(implementerFor("dart")).toBe(flutterDeveloper);
    for (const l of ["typescript", "python", "go"] as const) {
      expect(implementerFor(l)).toBe(softwareDeveloper);
    }
  });

  it("is a versioned agent role, allocated as feature implementation", () => {
    const role = ROLE_DEFINITIONS.find((r) => r.key === "flutter_developer");
    expect(role).toMatchObject({
      name: "Flutter Developer",
      responsibility: "feature_implementation",
    });
    // The role's instructions are exactly what the implementer, QA and reviewer receive.
    expect(role!.systemPrompt).toContain(flutterDeveloper.guidance);
    expect(role!.systemPrompt).toContain(flutterDeveloper.qaGuidance);
    expect(role!.systemPrompt).toContain(flutterDeveloper.reviewGuidance);
    expect(ROLE_DEFINITIONS.filter((r) => r.key === "software_developer")).toHaveLength(1);
  });

  it("asks for null-safe Dart, widget tests and the architecture's conventions", () => {
    expect(flutterDeveloper.guidance).toMatch(/null-safe/);
    expect(flutterDeveloper.guidance).toMatch(/testWidgets/);
    expect(flutterDeveloper.guidance).toMatch(/state management/);
    expect(flutterDeveloper.qaGuidance).toMatch(/_test\.dart/);
    // The architecture can record those conventions.
    expect(DECISION_CATEGORIES).toEqual(expect.arrayContaining(["state_management", "routing"]));
  });
});
