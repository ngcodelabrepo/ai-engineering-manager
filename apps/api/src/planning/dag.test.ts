import { describe, expect, it } from "vitest";
import {
  criticalPath,
  cycleIfAdded,
  findCycle,
  topologicalOrder,
  validatePlan,
  type DraftPlan,
  type DraftTicket,
} from "./dag.js";

function ticket(
  key: string,
  dependsOn: string[] = [],
  extra: Partial<DraftTicket> = {},
): DraftTicket {
  return {
    key,
    epicKey: "E1",
    parentKey: "",
    title: key,
    description: "d",
    businessContext: "b",
    technicalContext: "t",
    acceptanceCriteria: ["works"],
    dependsOn,
    priority: "medium",
    complexity: "medium",
    assignedRole: "backend_developer",
    requiredSkills: [],
    deliverables: [],
    testingRequirements: [],
    reviewRequirements: [],
    service: "api",
    userStoryIds: [],
    ...extra,
  };
}
function plan(tickets: DraftTicket[]): DraftPlan {
  return {
    summary: "s",
    milestones: [{ key: "M1", title: "m", goal: "g" }],
    epics: [{ key: "E1", milestoneKey: "M1", title: "e", description: "d" }],
    tickets,
  };
}

describe("validatePlan", () => {
  it("accepts a valid plan with parallel and sequential work", () => {
    expect(
      validatePlan(plan([ticket("T-1"), ticket("T-2"), ticket("T-3", ["T-1", "T-2"])])),
    ).toEqual([]);
  });

  it("rejects a dependency cycle and names it", () => {
    const errors = validatePlan(
      plan([ticket("T-1", ["T-3"]), ticket("T-2", ["T-1"]), ticket("T-3", ["T-2"])]),
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^dependency cycle: (T-\d -> ){3}T-\d$/);
  });

  it("rejects self-dependencies, unknown references and duplicate keys", () => {
    const errors = validatePlan(
      plan([
        ticket("T-1", ["T-1"]),
        ticket("T-2", ["T-9"], { epicKey: "E9", parentKey: "T-8" }),
        ticket("T-2"),
      ]),
    );
    expect(errors).toEqual(
      expect.arrayContaining([
        "ticket T-1 depends on itself",
        "ticket T-2 depends on unknown ticket T-9",
        "ticket T-2 points to unknown epic E9",
        "ticket T-2 has unknown parent T-8",
        "duplicate ticket key T-2",
      ]),
    );
  });

  it("rejects parent loops and tickets without acceptance criteria", () => {
    expect(
      validatePlan(
        plan([ticket("T-1", [], { parentKey: "T-2" }), ticket("T-2", [], { parentKey: "T-1" })]),
      ),
    ).toEqual([expect.stringMatching(/^parent loop: /)]);
    expect(validatePlan(plan([ticket("T-1", [], { acceptanceCriteria: [] })]))).toEqual([
      "ticket T-1 has no acceptance criteria",
    ]);
  });
});

describe("graph helpers", () => {
  const graph = new Map([
    ["A", []],
    ["B", ["A"]],
    ["C", ["B"]],
  ]);

  it("detects a cycle that a new edge would close", () => {
    expect(findCycle(graph)).toBeNull();
    expect(cycleIfAdded(graph, "A", "C")).toEqual(["A", "C", "B", "A"]);
    expect(cycleIfAdded(graph, "A", "A")).toEqual(["A", "A"]);
    expect(cycleIfAdded(graph, "C", "A")).toBeNull();
  });

  it("orders work after its dependencies and finds the weighted critical path", () => {
    const tickets = [
      ticket("T-3", ["T-1", "T-2"], { complexity: "low" }),
      ticket("T-1", [], { complexity: "high" }),
      ticket("T-2", [], { complexity: "low" }),
      ticket("T-4", [], { complexity: "medium" }),
    ];
    const order = topologicalOrder(tickets);
    expect(order.indexOf("T-1")).toBeLessThan(order.indexOf("T-3"));
    expect(order.indexOf("T-2")).toBeLessThan(order.indexOf("T-3"));
    expect(criticalPath(tickets)).toEqual(["T-1", "T-3"]);
  });
});
