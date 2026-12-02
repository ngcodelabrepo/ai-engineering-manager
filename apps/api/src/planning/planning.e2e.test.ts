import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WORKFLOW_RUNNER, type InProcessRunner } from "../architecture/runner.js";
import { FakeProvider } from "../gateway/provider.js";
import { startTestApp } from "../test/test-app.js";
import { PLANNING_RUNNER, type InProcessPlanningRunner } from "./runner.js";

class LiveFake extends FakeProvider {
  override readonly live: boolean = true;
}

/** A fake model answer: the planner's valid example plan with its graph changed. */
function planAnswer(edit: (plan: PlanJson) => void) {
  return async (req: Parameters<FakeProvider["send"]>[0]) => {
    const res = await new FakeProvider().send(req);
    const block = res.content[0] as { type: "text"; text: string };
    const plan = JSON.parse(block.text) as PlanJson;
    edit(plan);
    return { ...res, content: [{ type: "text" as const, text: JSON.stringify(plan) }] };
  };
}
interface PlanJson {
  tickets: { key: string; dependsOn: string[] }[];
}

interface Ticket {
  id: string;
  key: string;
  status: string;
  architectureVersionId: string;
  dependsOn: string[];
  onCriticalPath: boolean;
  acceptanceCriteria: string[];
  assignedRole: string;
  epicKey: string;
}

async function setup(opts: { live?: boolean } = {}) {
  const provider = opts.live ? new LiveFake() : new FakeProvider();
  const app = await startTestApp({ modelProvider: provider });
  const owner = await app.token("auth0|owner", { email: "owner@example.com" });
  const mfa = await app.token("auth0|owner", { email: "owner@example.com", amr: ["mfa"] });
  const viewer = await app.token("auth0|viewer", { email: "viewer@example.com" });
  for (const t of [owner, viewer]) await app.call("GET", "/me", { token: t });
  const orgId: string = (
    await app.call("POST", "/orgs", { token: owner, body: { name: "A", slug: "org-a" } })
  ).body.id;
  await app.call("PUT", `/orgs/${orgId}/members`, {
    token: owner,
    body: { email: "viewer@example.com", role: "viewer" },
  });
  const projectId: string = (
    await app.call("POST", `/orgs/${orgId}/projects`, { token: owner, body: { name: "Food" } })
  ).body.id;
  const base = `/orgs/${orgId}/projects/${projectId}`;
  await app.call("POST", `${base}/requirements`, {
    token: owner,
    body: { kind: "functional", body: "Customers order food" },
  });
  const planner = app.get<InProcessPlanningRunner>(PLANNING_RUNNER);

  /** Generates (fake model), approves every decision and locks the architecture. */
  async function lockArchitecture(): Promise<string> {
    const started = await app.call("POST", `${base}/architecture`, {
      token: owner,
      body: { confirm: true },
    });
    await app.get<InProcessRunner>(WORKFLOW_RUNNER).last;
    const v = `/orgs/${orgId}/architecture-versions/${started.body.id}`;
    const version = await app.call("GET", v, { token: owner });
    for (const d of version.body.decisions as { id: string }[]) {
      await app.call("POST", `${v}/decisions/${d.id}/approve`, { token: mfa });
    }
    expect((await app.call("POST", `${v}/approve`, { token: mfa })).status).toBe(200);
    return started.body.id;
  }
  async function plan(body: Record<string, unknown> = {}) {
    const res = await app.call("POST", `${base}/plan`, { token: owner, body });
    await planner.last;
    return res;
  }
  async function getPlan(id: string) {
    return (await app.call("GET", `/orgs/${orgId}/plans/${id}`, { token: viewer })).body as {
      status: string;
      error: string | null;
      architectureVersionId: string;
      architectureVersion: { id: string; number: number };
      milestones: { key: string }[];
      epics: { key: string; milestoneKey: string }[];
      tickets: Ticket[];
    };
  }
  return { app, provider, owner, viewer, orgId, base, lockArchitecture, plan, getPlan };
}

describe("planning from a locked architecture", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  let versionId: string;
  let planId: string;

  beforeAll(async () => {
    t = await setup();
  }, 60_000);
  afterAll(async () => {
    await t?.app.close();
  });

  it("refuses to plan before the architecture is locked", async () => {
    const res = await t.plan();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("architecture_not_locked");
    versionId = await t.lockArchitecture();
  });

  it("only owners and admins start planning", async () => {
    expect((await t.app.call("POST", `${t.base}/plan`, { token: t.viewer })).status).toBe(403);
  });

  it("plans milestones, epics and tickets, each linked to the locked version", async () => {
    const res = await t.plan();
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: "generating", architectureVersionId: versionId });
    planId = res.body.id;

    const plan = await t.getPlan(planId);
    expect(plan.status).toBe("ready");
    expect(plan.architectureVersion).toMatchObject({ id: versionId, number: 1 });
    expect(plan.milestones.map((m) => m.key)).toEqual(["M1"]);
    expect(plan.epics.every((e) => e.milestoneKey === "M1")).toBe(true);
    expect(plan.tickets.map((x) => x.key)).toEqual(["T-1", "T-2", "T-3"]);
    for (const ticket of plan.tickets) {
      expect(ticket.architectureVersionId).toBe(versionId);
      expect(ticket.acceptanceCriteria.length).toBeGreaterThan(0);
      expect(ticket.assignedRole).toBeTruthy();
    }
    // No dependencies: ready. Waiting on others: backlog.
    const byKey = Object.fromEntries(plan.tickets.map((x) => [x.key, x]));
    expect(byKey["T-1"]).toMatchObject({ status: "ready", dependsOn: [] });
    expect(byKey["T-2"]).toMatchObject({ status: "backlog", dependsOn: ["T-1"] });
    expect(plan.tickets.every((x) => x.onCriticalPath)).toBe(true);
  });

  it("enforces the version link in the database", async () => {
    const err = await t.app.db
      .execute(
        sql`update planning.tickets set architecture_version_id = null where plan_id = ${planId}`,
      )
      .then(
        () => null,
        (e: Error & { cause?: Error }) => e,
      );
    expect(String(err?.cause?.message ?? err?.message)).toMatch(/null value/);
  });

  it("rejects a dependency that would create a cycle, naming the cycle", async () => {
    const url = `/orgs/${t.orgId}/plans/${planId}/tickets/T-1/dependencies`;
    const res = await t.app.call("POST", url, { token: t.owner, body: { dependsOn: "T-3" } });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe("dependency_cycle");
    expect(res.body.cycle).toEqual(["T-1", "T-3", "T-2", "T-1"]);
    const self = await t.app.call("POST", url, { token: t.owner, body: { dependsOn: "T-1" } });
    expect(self.status).toBe(422);
    expect((await t.getPlan(planId)).tickets[0]!.dependsOn).toEqual([]);
  });

  it("adds and removes valid dependencies, updating status and critical path", async () => {
    const url = (k: string) => `/orgs/${t.orgId}/plans/${planId}/tickets/${k}/dependencies`;
    // Make T-3 independent of T-2, then depend on T-1 only.
    await t.app.call("DELETE", `${url("T-3")}/T-2`, { token: t.owner });
    let plan = await t.getPlan(planId);
    let t3 = plan.tickets.find((x) => x.key === "T-3")!;
    expect(t3).toMatchObject({ status: "ready", dependsOn: [] });

    const added = await t.app.call("POST", url("T-3"), {
      token: t.owner,
      body: { dependsOn: "T-1" },
    });
    expect(added.status).toBe(200);
    expect(added.body.criticalPath).toEqual(["T-1", "T-2"]);
    plan = await t.getPlan(planId);
    t3 = plan.tickets.find((x) => x.key === "T-3")!;
    expect(t3).toMatchObject({ status: "backlog", dependsOn: ["T-1"], onCriticalPath: false });

    expect(
      (await t.app.call("POST", url("T-3"), { token: t.viewer, body: { dependsOn: "T-2" } }))
        .status,
    ).toBe(403);
    const audit = await t.app.call("GET", `/orgs/${t.orgId}/audit`, { token: t.owner });
    const actions = (audit.body.items ?? audit.body).map((e: { action: string }) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "plan.requested",
        "plan.ready",
        "ticket.dependency_added",
        "ticket.dependency_removed",
      ]),
    );
  });

  it("asks the planner once more when its plan has a cycle, then saves the fix", async () => {
    t.provider.enqueue(
      planAnswer((p) => {
        p.tickets[0]!.dependsOn = ["T-3"]; // T-1 -> T-3 -> T-2 -> T-1
      }),
    );
    const res = await t.plan();
    const plan = await t.getPlan(res.body.id);
    expect(plan.status).toBe("ready");
    expect(plan.tickets[0]!.dependsOn).toEqual([]);
    // The new plan replaced the previous one; only the current plan can be edited.
    expect((await t.getPlan(planId)).status).toBe("superseded");
    const stale = await t.app.call(
      "POST",
      `/orgs/${t.orgId}/plans/${planId}/tickets/T-3/dependencies`,
      {
        token: t.owner,
        body: { dependsOn: "T-2" },
      },
    );
    expect(stale.status).toBe(409);
  });

  it("fails clearly when the corrected plan still has a cycle", async () => {
    const cyclic = planAnswer((p) => {
      p.tickets[0]!.dependsOn = ["T-2"];
    });
    t.provider.enqueue(cyclic);
    t.provider.enqueue(cyclic);
    const res = await t.plan();
    const plan = await t.getPlan(res.body.id);
    expect(plan.status).toBe("failed");
    expect(plan.error).toMatch(/dependency cycle: T-1 -> T-2 -> T-1/);
    expect(plan.tickets).toHaveLength(0);
    const list = await t.app.call("GET", `${t.base}/plans`, { token: t.viewer });
    expect(list.body.map((p: { status: string }) => p.status)).toEqual([
      "failed",
      "ready",
      "superseded",
    ]);
  });
});

describe("planning cost guard", () => {
  it("asks for confirmation before spending real credits", async () => {
    const t = await setup({ live: true });
    try {
      await t.lockArchitecture();
      const res = await t.plan();
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("confirm_cost");
      expect(res.body.estimate).toMatchObject({ live: true, runs: 2 });
      const ok = await t.plan({ confirm: true });
      expect(ok.status).toBe(202);
    } finally {
      await t.app.close();
    }
  }, 60_000);
});
