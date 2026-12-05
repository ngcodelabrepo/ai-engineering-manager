import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ReviewService } from "../review/review.service.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository, openedRun, projectWithPlan } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";
import { FakeProvider } from "./provider.js";
import { modelInvocations } from "./gateway.schema.js";

const REPO = { fullName: "acme/shop", installationId: 101, repositoryId: 9001 };
const SEED = { "package.json": JSON.stringify({ name: "shop", scripts: { test: "node --test" } }) };

type Row = { usd: number; calls: number };

/**
 * MB-2: the cost dashboard's breakdowns. Real flows spend through the gateway (architecture and
 * planning agents, an independent review), plus an implementation call recorded under its
 * ticket run and one call that belongs to nothing; every breakdown must add up to the ledger.
 */
describe("cost dashboard", () => {
  const gh = new FakeGitHub();
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let t: Awaited<ReturnType<typeof projectWithPlan>>;

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [{ id: 9001, name: "shop", files: SEED }]);
    app = await startTestApp({ githubApp: gh, modelProvider: new FakeProvider() });
    t = await projectWithPlan(app);
    await linkRepository(app, t, 101, 9001);
    const opened = await openedRun(app, gh, t, REPO, "T-1", { "a.js": "1;\n" });
    await app.call("POST", `/orgs/${t.orgId}/ticket-runs/${opened.run.id}/reviews`, {
      token: t.owner,
      body: {},
    });
    await app.get<ReviewService>(ReviewService).last;
    // The implementer's own call (what the sandboxed agent spends under its ticket run).
    await app.db.insert(modelInvocations).values([
      {
        orgId: t.orgId,
        runId: opened.run.id,
        ticketId: t.ticket("T-1").id,
        model: "anthropic/claude-sonnet-5-5",
        attempt: 1,
        status: "completed",
        maxTokens: 1000,
        reservedUsd: 0.2,
        costUsd: 0.123457,
      },
      {
        orgId: t.orgId,
        runId: "not-a-run",
        model: "anthropic/claude-haiku-5-5",
        attempt: 1,
        status: "completed",
        maxTokens: 1000,
        reservedUsd: 0.01,
        costUsd: 0.004321,
      },
      // A live reservation: counted against the cap, not yet spent.
      {
        orgId: t.orgId,
        runId: "in-flight",
        model: "anthropic/claude-opus-5-5",
        attempt: 1,
        status: "reserved",
        maxTokens: 1000,
        reservedUsd: 0.5,
      },
    ]);
  }, 90_000);
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  it("splits the month's spend by project, role, model and day, and every split adds up to the ledger", async () => {
    const res = await app.call("GET", `/orgs/${t.orgId}/costs`, { token: t.owner });
    expect(res.status).toBe(200);
    const c = res.body;
    const ledger = (
      await app.pglite.query<{ v: number }>(
        `select coalesce(sum(cost_usd), 0)::float8 as v from gateway.model_invocations where org_id = $1`,
        [t.orgId],
      )
    ).rows[0]!.v;
    const cents = (n: number) => Math.round(n * 100);
    const total = (rows: Row[]) => rows.reduce((s, r) => s + Number(r.usd), 0);
    expect(cents(c.spentUsd)).toBe(cents(ledger));
    for (const split of [c.byProject, c.byRole, c.byModel, c.byDay]) {
      expect(cents(total(split))).toBe(cents(ledger));
      expect(Math.abs(total(split) - ledger)).toBeLessThan(1e-5);
    }

    expect(c.byProject).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ projectId: t.projectId, name: "Food" }),
        expect.objectContaining({
          projectId: null,
          name: "Not linked to a project",
          usd: 0.004321,
        }),
      ]),
    );
    const roles = c.byRole.map((r: { role: string }) => r.role);
    // Implementation under the ticket's role; review and planning under their agent roles.
    expect(roles).toEqual(expect.arrayContaining(["code_reviewer", "unattributed"]));
    const implementer = c.byRole.find((r: { role: string; usd: number }) => r.usd === 0.123457);
    expect(implementer).toBeDefined();
    expect(["code_reviewer", "unattributed"]).not.toContain(implementer.role);

    // In-flight reservations count against the cap.
    expect(c.reservedUsd).toBeCloseTo(0.5, 6);
    expect(c.remainingUsd).toBeCloseTo(10 - c.spentUsd - 0.5, 6);
    expect(c.usedPct).toBeCloseTo(((c.spentUsd + 0.5) / 10) * 100, 0);
  });

  it("is for owners and admins only, and checks the month", async () => {
    const viewer = await app.token("auth0|viewer", { email: "viewer@example.com" });
    await app.call("GET", "/me", { token: viewer });
    await app.call("PUT", `/orgs/${t.orgId}/members`, {
      token: t.owner,
      body: { email: "viewer@example.com", role: "viewer" },
    });
    expect((await app.call("GET", `/orgs/${t.orgId}/costs`, { token: viewer })).status).toBe(403);
    expect(
      (await app.call("GET", `/orgs/${t.orgId}/costs?month=2026-13x`, { token: t.owner })).status,
    ).toBe(422);
    const past = await app.call("GET", `/orgs/${t.orgId}/costs?month=2020-01`, { token: t.owner });
    expect(past.body).toMatchObject({ month: "2020-01", spentUsd: 0, byProject: [], byRole: [] });
  });
});
