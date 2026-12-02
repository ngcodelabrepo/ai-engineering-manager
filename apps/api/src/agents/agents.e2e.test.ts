import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AllocationService } from "../allocation/allocation.service.js";
import { AuditService } from "../audit/audit.service.js";
import { FakeProvider, type ProviderResponse } from "../gateway/provider.js";
import { ModelsService } from "../models/models.service.js";
import { startTestApp } from "../test/test-app.js";
import { AgentsService } from "./agents.service.js";
import { productManager } from "./roles/product-manager.js";

class LiveFake extends FakeProvider {
  override readonly live: boolean = true;
}

const text = (t: string): ProviderResponse => ({
  content: [{ type: "text", text: t }],
  stopReason: "end_turn",
  usage: { inputTokens: 500, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 },
});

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
      body: { name: "Food delivery", description: "Order food from local restaurants" },
    })
  ).body.id;
  const base = `/orgs/${orgId}/projects/${projectId}`;
  const waitForRun = async (runId: string) => {
    for (let i = 0; i < 100; i++) {
      const r = await app.call("GET", `/orgs/${orgId}/agent-runs/${runId}`, { token: owner });
      if (r.body.status === "succeeded" || r.body.status === "failed") return r.body;
      await new Promise((res) => setTimeout(res, 50));
    }
    throw new Error("run did not finish");
  };
  return { app, provider, owner, viewer, orgId, projectId, base, waitForRun };
}

describe("Product Manager agent (fake model)", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => {
    t = await setup();
    for (const body of [
      { kind: "functional", body: "Customers browse restaurants near them and order food" },
      { kind: "functional", body: "Customers pay by card or UPI" },
      { kind: "non_functional", body: "Order placement must feel instant" },
    ]) {
      await t.app.call("POST", `${t.base}/requirements`, { token: t.owner, body });
    }
    await t.app.call("PUT", `${t.base}/tech-preferences/mobile`, {
      token: t.owner,
      body: { preference: "Flutter", isHardConstraint: true },
    });
  }, 60_000);
  afterAll(async () => {
    await t?.app.close();
  });
  beforeEach(() => t.provider.reset());

  it("turns requirements into stories that match the schema", async () => {
    const start = await t.app.call("POST", `${t.base}/analysis`, { token: t.owner });
    expect(start.status).toBe(202);
    expect(start.body.status).toBe("queued");
    const run = await t.waitForRun(start.body.id);
    expect(run).toMatchObject({
      status: "succeeded",
      role: "product_manager",
      roleVersion: 1,
      attempts: 1,
      model: "anthropic/claude-opus-5-5",
      effort: "high",
    });
    expect(Object.keys(run.output).sort()).toEqual(
      ["missingRequirements", "openQuestions", "risks", "summary", "userStories"].sort(),
    );
    expect(run.output.userStories[0]).toMatchObject({ priority: "must" });
    expect(run.costUsd).toBeGreaterThan(0);
  });

  it("sends the role's prompt, the schema and the project's requirements to the model", async () => {
    const start = await t.app.call("POST", `${t.base}/analysis`, { token: t.owner });
    await t.waitForRun(start.body.id);
    const req = t.provider.calls.at(-1)!;
    expect(req.system).toBe(productManager.systemPrompt);
    expect(req.jsonSchema).toEqual(productManager.outputSchema);
    const sent = JSON.parse(req.messages[0]!.content as string);
    expect(sent.requirements.map((r: { text: string }) => r.text)).toContain(
      "Customers pay by card or UPI",
    );
    expect(sent.technologyPreferences).toEqual([
      { layer: "mobile", preference: "Flutter", hardConstraint: true },
    ]);
  });

  it("records the allocation and the outcome", async () => {
    const start = await t.app.call("POST", `${t.base}/analysis`, { token: t.owner });
    await t.waitForRun(start.body.id);
    const allocations = await t.app.call("GET", `/orgs/${t.orgId}/allocations`, { token: t.owner });
    expect(allocations.body.some((a: { subjectId: string }) => a.subjectId === start.body.id)).toBe(
      true,
    );
    const audit = await t.app.call("GET", `/orgs/${t.orgId}/audit`, { token: t.owner });
    expect(audit.body[0]).toMatchObject({
      action: "agent_run.succeeded",
      subjectId: start.body.id,
    });
  });

  it("retries once at higher effort when the answer is not valid JSON", async () => {
    t.provider.enqueue(text("Sure! Here are the stories: ..."));
    const start = await t.app.call("POST", `${t.base}/analysis`, { token: t.owner });
    const run = await t.waitForRun(start.body.id);
    expect(run).toMatchObject({ status: "succeeded", attempts: 2, effort: "max" });
  });

  it("fails clearly when the answer never matches the schema", async () => {
    t.provider.enqueue(text('{"summary": "x"}'), text("nope"));
    const start = await t.app.call("POST", `${t.base}/analysis`, { token: t.owner });
    const run = await t.waitForRun(start.body.id);
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/did not match the required format after 2 attempts/);
    expect(run.output).toBeNull();
  });

  it("lists runs for the project, newest first", async () => {
    const res = await t.app.call("GET", `${t.base}/agent-runs`, { token: t.viewer });
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThanOrEqual(5);
    expect(res.body[0].status).toBe("failed");
  });

  it("only owners and admins start analyses; viewers can read them", async () => {
    expect((await t.app.call("POST", `${t.base}/analysis`, { token: t.viewer })).status).toBe(403);
    expect(
      (await t.app.call("GET", `${t.base}/analysis/estimate`, { token: t.viewer })).status,
    ).toBe(200);
  });
});

describe("guards", () => {
  it("needs at least one requirement", async () => {
    const t = await setup();
    try {
      expect((await t.app.call("POST", `${t.base}/analysis`, { token: t.owner })).status).toBe(422);
    } finally {
      await t.app.close();
    }
  }, 60_000);

  it("fails the run with a clear message when the budget is too small", async () => {
    const t = await setup({ perRunUsd: 0.01 });
    try {
      await t.app.call("POST", `${t.base}/requirements`, {
        token: t.owner,
        body: { kind: "functional", body: "Customers order food" },
      });
      const start = await t.app.call("POST", `${t.base}/analysis`, { token: t.owner });
      const run = await t.waitForRun(start.body.id);
      expect(run.status).toBe("failed");
      expect(run.error).toMatch(/run budget has too little left/);
      expect(run.costUsd).toBe(0);
    } finally {
      await t.app.close();
    }
  }, 60_000);

  it("asks for confirmation with a cost estimate before spending real credits", async () => {
    const t = await setup({ live: true });
    try {
      await t.app.call("POST", `${t.base}/requirements`, {
        token: t.owner,
        body: { kind: "functional", body: "Customers order food" },
      });
      const first = await t.app.call("POST", `${t.base}/analysis`, { token: t.owner });
      expect(first.status).toBe(409);
      expect(first.body.code).toBe("confirm_cost");
      expect(first.body.estimate).toMatchObject({
        live: true,
        model: "anthropic/claude-opus-5-5",
        maxAttempts: 2,
      });
      expect(first.body.estimate.maxUsdPerAttempt).toBeGreaterThan(0);
      expect(first.body.estimate.maxUsdPerAttempt).toBeLessThan(1);
      expect(t.provider.calls).toHaveLength(0);

      const confirmed = await t.app.call("POST", `${t.base}/analysis`, {
        token: t.owner,
        body: { confirm: true },
      });
      expect(confirmed.status).toBe(202);
      expect((await t.waitForRun(confirmed.body.id)).status).toBe("succeeded");
    } finally {
      await t.app.close();
    }
  }, 60_000);

  it("won't start a second analysis while one is running", async () => {
    const t = await setup();
    try {
      await t.app.call("POST", `${t.base}/requirements`, {
        token: t.owner,
        body: { kind: "functional", body: "Customers order food" },
      });
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      t.provider.enqueue(async (req) => {
        await gate;
        return new FakeProvider().send(req);
      });
      const first = await t.app.call("POST", `${t.base}/analysis`, { token: t.owner });
      const second = await t.app.call("POST", `${t.base}/analysis`, { token: t.owner });
      expect(second.status).toBe(409);
      expect(second.body).toMatchObject({ code: "already_running", runId: first.body.id });
      release();
      expect((await t.waitForRun(first.body.id)).status).toBe("succeeded");
    } finally {
      await t.app.close();
    }
  }, 60_000);
});

describe("role versioning", () => {
  it("re-seeding is idempotent and a changed prompt becomes version 2", async () => {
    const t = await setup();
    try {
      const svc = new AgentsService(
        t.app.db,
        null as unknown as AllocationService,
        null as never,
        new ModelsService(t.app.db, new AuditService(t.app.db)),
        new AuditService(t.app.db),
      );
      await svc.seedRoles();
      expect((await svc.latestVersion("product_manager")).version).toBe(1);
      await svc.seedRoles([
        { ...productManager, systemPrompt: productManager.systemPrompt + "\nBe brief." },
      ]);
      const v2 = await svc.latestVersion("product_manager");
      expect(v2.version).toBe(2);
      expect(v2.systemPrompt).toMatch(/Be brief\.$/);
    } finally {
      await t.app.close();
    }
  }, 60_000);
});
