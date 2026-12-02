import { describe, expect, it } from "vitest";
import {
  architectureProcess,
  type ArchitectureActivities,
  type ArchitectureInput,
} from "./process.js";

const input: ArchitectureInput = { orgId: "o", projectId: "p", versionId: "v", userId: "u" };

function fakeActs(failOn?: string) {
  const steps: string[] = [];
  const payloads = new Map<string, Record<string, unknown>>();
  const messages: string[] = [];
  let failed: string | undefined;
  let completed: Record<string, unknown> | undefined;
  const acts: ArchitectureActivities = {
    loadContext: async () => ({ requirements: ["r1"] }),
    runAgent: async ({ step, roleKey, payload }) => {
      steps.push(step);
      payloads.set(step, payload);
      if (step === failOn) return { runId: step, ok: false, error: "boom" };
      const output =
        roleKey === "technical_lead_review"
          ? {
              objections: [
                { id: "OBJ-1", to: "database_architect", category: "database" },
                { id: "OBJ-2", to: "solution_architect", category: "hosting" },
              ],
              contradictions: [],
            }
          : { role: roleKey, decisions: [] };
      return { runId: step, ok: true, output };
    },
    recordMessage: async ({ round, role, kind }) => {
      messages.push(`${round}:${role}:${kind}`);
    },
    complete: async ({ consolidation }) => {
      completed = consolidation;
    },
    fail: async ({ reason }) => {
      failed = reason;
    },
  };
  return {
    acts,
    steps,
    payloads,
    messages,
    get failed() {
      return failed;
    },
    get completed() {
      return completed;
    },
  };
}

describe("architecture process (bounded discussion)", () => {
  it("runs proposals, one challenge, one revision and a consolidation, then stops", async () => {
    const f = fakeActs();
    expect(await architectureProcess(f.acts, input)).toBe("draft");
    expect(f.steps.slice(0, 3).sort()).toEqual(
      ["r1:backend_architect", "r1:database_architect", "r1:solution_architect"].sort(),
    );
    expect(f.steps[3]).toBe("r1:technical_lead_review");
    expect(f.steps.slice(4, 7).sort()).toEqual(
      ["r2:backend_architect", "r2:database_architect", "r2:solution_architect"].sort(),
    );
    expect(f.steps[7]).toBe("r2:technical_lead_consolidation");
    expect(f.steps).toHaveLength(8);
    expect(f.messages).toHaveLength(8);
    expect(f.completed).toBeDefined();
  });

  it("sends each architect only the objections addressed to them", async () => {
    const f = fakeActs();
    await architectureProcess(f.acts, input);
    const ids = (step: string) =>
      (f.payloads.get(step)!.objections as Array<{ id: string }>).map((o) => o.id);
    expect(ids("r2:database_architect")).toEqual(["OBJ-1"]);
    expect(ids("r2:solution_architect")).toEqual(["OBJ-2"]);
    expect(ids("r2:backend_architect")).toEqual([]);
    expect(f.payloads.get("r2:backend_architect")!.otherProposals).toHaveProperty(
      "database_architect",
    );
  });

  it.each([
    ["r1:database_architect", "proposals"],
    ["r1:technical_lead_review", "technical lead review"],
    ["r2:solution_architect", "revisions"],
    ["r2:technical_lead_consolidation", "consolidation"],
  ])("stops and marks the version failed when %s fails", async (step, stage) => {
    const f = fakeActs(step);
    expect(await architectureProcess(f.acts, input)).toBe("failed");
    expect(f.failed).toMatch(new RegExp(`^${stage}: boom`));
    expect(f.completed).toBeUndefined();
  });

  it("fails cleanly when the project can't be loaded", async () => {
    const f = fakeActs();
    f.acts.loadContext = async () => {
      throw new Error("requirements analysis failed");
    };
    expect(await architectureProcess(f.acts, input)).toBe("failed");
    expect(f.failed).toMatch(/loading the project: requirements analysis failed/);
    expect(f.steps).toEqual([]);
  });
});
