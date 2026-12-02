import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeProvider } from "../gateway/provider.js";
import { startTestApp } from "../test/test-app.js";
import { ArchitectureActivitiesService } from "./architecture.activities.js";
import { WORKFLOW_RUNNER, type InProcessRunner } from "./runner.js";

class LiveFake extends FakeProvider {
  override readonly live: boolean = true;
}

async function setup(opts: { live?: boolean; perRunUsd?: number } = {}) {
  const provider = opts.live ? new LiveFake() : new FakeProvider();
  const app = await startTestApp({
    modelProvider: provider,
    budgetLimits: { monthlyUsd: 10, perRunUsd: opts.perRunUsd ?? 1, perTicketUsd: 5 },
  });
  const owner = await app.token("auth0|owner", { email: "owner@example.com" });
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
    await app.call("POST", `/orgs/${orgId}/projects`, {
      token: owner,
      body: { name: "Food delivery" },
    })
  ).body.id;
  const base = `/orgs/${orgId}/projects/${projectId}`;
  await app.call("POST", `${base}/requirements`, {
    token: owner,
    body: { kind: "functional", body: "Customers order food from nearby restaurants" },
  });
  const runner = app.get<InProcessRunner>(WORKFLOW_RUNNER);
  return { app, provider, owner, viewer, orgId, projectId, base, runner };
}

describe("architecture discussion (in-process runner, fake model)", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  let versionId: string;

  beforeAll(async () => {
    t = await setup();
    await t.app.call("PUT", `${t.base}/tech-preferences/backend`, {
      token: t.owner,
      body: { preference: "Go", isHardConstraint: true },
    });
    await t.app.call("PUT", `${t.base}/tech-preferences/mobile`, {
      token: t.owner,
      body: { preference: "Flutter", isHardConstraint: true },
    });
  }, 60_000);
  afterAll(async () => {
    await t?.app.close();
  });

  it("starts a version and refuses a second one while it is generating", async () => {
    // Hold the first model call so the discussion is still running when the second request arrives.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.provider.enqueue(async (req) => {
      await gate;
      return new FakeProvider().send(req);
    });
    const res = await t.app.call("POST", `${t.base}/architecture`, { token: t.owner });
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ number: 1, status: "generating", durable: false });
    versionId = res.body.id;
    const again = await t.app.call("POST", `${t.base}/architecture`, { token: t.owner });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: "already_running", versionId });
    release();
    await t.runner.last;
  });

  it("produces decisions with every justification field, and the full discussion", async () => {
    const res = await t.app.call("GET", `/orgs/${t.orgId}/architecture-versions/${versionId}`, {
      token: t.viewer,
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("draft");
    expect(res.body.summary).toBeTruthy();
    expect(res.body.decisions.length).toBeGreaterThan(0);
    for (const d of res.body.decisions) {
      expect(d.status).toBe("proposed");
      expect(d.options.length).toBeGreaterThan(0);
      for (const o of d.options) {
        for (const field of [
          "technology",
          "summary",
          "advantages",
          "disadvantages",
          "scalability",
          "performance",
          "security",
          "operationalComplexity",
          "cost",
          "compatibility",
        ]) {
          expect(o).toHaveProperty(field);
        }
      }
      expect(d.options.filter((o: { recommended: boolean }) => o.recommended)).toHaveLength(1);
    }
    expect(
      res.body.discussion
        .map((m: { round: number; role: string; kind: string }) => `${m.round}:${m.kind}`)
        .sort(),
    ).toEqual(
      [
        "1:proposal",
        "1:proposal",
        "1:proposal",
        "1:objections",
        "2:revision",
        "2:revision",
        "2:revision",
        "2:consolidation",
      ].sort(),
    );
  });

  it("keeps the owner's hard constraints as user-selected decisions", async () => {
    const res = await t.app.call("GET", `/orgs/${t.orgId}/architecture-versions/${versionId}`, {
      token: t.owner,
    });
    const byCat = Object.fromEntries(
      res.body.decisions.map((d: { category: string }) => [d.category, d]),
    );
    expect(byCat.backend_language).toMatchObject({ source: "user", recommended: "Go" });
    expect(byCat.mobile_framework).toMatchObject({ source: "user", recommended: "Flutter" });
    expect(
      byCat.backend_language.options.find((o: { recommended: boolean }) => o.recommended)
        .technology,
    ).toBe("Go");
    // The fake Technical Lead recommended something else for the backend language: kept, and noted.
    expect(
      res.body.openRisks.some((r: { risk: string }) =>
        r.risk.includes("your fixed choice Go was kept"),
      ),
    ).toBe(true);
    // AI picks are never approved here; approval is the owner's (MA-6).
    expect(res.body.decisions.every((d: { status: string }) => d.status === "proposed")).toBe(true);
  });

  it("ran the Product Manager first, then 8 discussion steps, each once", async () => {
    const runs = await t.app.call("GET", `${t.base}/agent-runs`, { token: t.owner });
    const roles = runs.body.map((r: { role: string }) => r.role).sort();
    expect(roles).toEqual(
      [
        "backend_architect",
        "backend_architect",
        "database_architect",
        "database_architect",
        "product_manager",
        "solution_architect",
        "solution_architect",
        "technical_lead_consolidation",
        "technical_lead_review",
      ].sort(),
    );
    expect(runs.body.every((r: { status: string }) => r.status === "succeeded")).toBe(true);
  });

  it("reuses a finished step instead of paying twice when a step is retried", async () => {
    const activities = t.app.get<ArchitectureActivitiesService>(ArchitectureActivitiesService);
    const callsBefore = t.provider.calls.length;
    const again = await activities.runAgent({
      input: { orgId: t.orgId, projectId: t.projectId, versionId },
      step: "r1:solution_architect",
      roleKey: "solution_architect",
      payload: {},
    });
    expect(again.ok).toBe(true);
    expect(t.provider.calls.length).toBe(callsBefore);
  });

  it("records the proposal in the audit log and lists versions", async () => {
    const audit = await t.app.call("GET", `/orgs/${t.orgId}/audit`, { token: t.owner });
    expect(
      audit.body.some(
        (e: { action: string; subjectId: string }) =>
          e.action === "architecture.proposed" && e.subjectId === versionId,
      ),
    ).toBe(true);
    const list = await t.app.call("GET", `${t.base}/architecture`, { token: t.viewer });
    expect(list.body.map((v: { number: number }) => v.number)).toEqual([1]);
  });

  it("only owners and admins start a discussion", async () => {
    expect((await t.app.call("POST", `${t.base}/architecture`, { token: t.viewer })).status).toBe(
      403,
    );
  });
});

describe("architecture guards", () => {
  it("asks for confirmation with the worst-case total before spending real credits", async () => {
    const t = await setup({ live: true });
    try {
      const res = await t.app.call("POST", `${t.base}/architecture`, { token: t.owner });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("confirm_cost");
      expect(res.body.estimate).toMatchObject({ live: true, runs: 8, perRunCapUsd: 1 });
      expect(res.body.estimate.maxUsd).toBeLessThanOrEqual(8);
      expect(t.provider.calls).toHaveLength(0);
    } finally {
      await t.app.close();
    }
  }, 60_000);

  it("marks the version failed with a clear reason when the budget is too small", async () => {
    const t = await setup({ perRunUsd: 0.01 });
    try {
      const res = await t.app.call("POST", `${t.base}/architecture`, { token: t.owner });
      await t.runner.last;
      const v = await t.app.call("GET", `/orgs/${t.orgId}/architecture-versions/${res.body.id}`, {
        token: t.owner,
      });
      expect(v.body.status).toBe("failed");
      expect(v.body.error).toMatch(/requirements analysis failed|budget/);
    } finally {
      await t.app.close();
    }
  }, 60_000);
});
