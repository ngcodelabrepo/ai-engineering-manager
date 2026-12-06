import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ticketRuns } from "../execution/execution.schema.js";
import { FakeProvider } from "../gateway/provider.js";
import { tickets } from "../planning/planning.schema.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository, openedRun, projectWithPlan } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";

const REPO = { fullName: "acme/shop", installationId: 101, repositoryId: 9001 };
const SEED = { "package.json": JSON.stringify({ name: "shop", scripts: { test: "node --test" } }) };

/** MB-7: each pull request's change risk, from its real diff, under the project's rules. */
describe("change risk", () => {
  const gh = new FakeGitHub();
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let t: Awaited<ReturnType<typeof projectWithPlan>>;
  const runs: Record<string, string> = {};

  const risk = async (runId: string) =>
    (await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${runId}/risk`, { token: t.owner })).body;
  const putRules = (token: string, body: unknown) =>
    app.call("PUT", `/orgs/${t.orgId}/projects/${t.projectId}/risk-rules`, { token, body });

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [{ id: 9001, name: "shop", files: SEED }]);
    app = await startTestApp({ githubApp: gh, modelProvider: new FakeProvider() });
    t = await projectWithPlan(app);
    await linkRepository(app, t, 101, 9001);
    await app.db.update(tickets).set({ complexity: "low" }).where(eq(tickets.planId, t.planId));
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  it("rates a small change to ordinary code low", async () => {
    const { run } = await openedRun(app, gh, t, REPO, "T-1", {
      "src/todo.js": "module.exports = 1;\n",
      "test/todo.test.js": "require('node:test');\n",
    });
    runs["T-1"] = run.id;
    expect(await risk(run.id)).toMatchObject({
      level: "low",
      reasons: [],
      files: 2,
      linesChanged: 2,
      note: null,
    });
    // Readiness carries it too (MB-8 reads it there).
    const ready = await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${run.id}/merge-readiness`, {
      token: t.owner,
    });
    expect(ready.body.risk).toMatchObject({ level: "low", headSha: run.headSha });
  });

  it("rates migrations, CI and dependency changes from the pull request's files", async () => {
    const { run } = await openedRun(app, gh, t, REPO, "T-2", {
      "apps/api/drizzle/0001_add.sql": "create table x();\n",
      ".github/workflows/ci.yml": "on: push\n",
      "package.json": JSON.stringify({ name: "shop", dependencies: { left: "1" } }),
    });
    runs["T-2"] = run.id;
    const r = await risk(run.id);
    expect(r.level).toBe("high");
    expect(r.reasons.map((x: { rule: string }) => x.rule)).toEqual([
      "Database migrations",
      "CI and infrastructure",
      "Dependencies",
    ]);
    expect(r.reasons[0].detail).toBe("apps/api/drizzle/0001_add.sql");
  });

  it("follows the project's rules (approvers, with MFA), and re-assesses when they change", async () => {
    const { run } = await openedRun(app, gh, t, REPO, "T-3", { "src/payments/stripe.js": "1;\n" });
    expect((await risk(run.id)).level).toBe("low");

    const defaults = (
      await app.call("GET", `/orgs/${t.orgId}/projects/${t.projectId}/risk-rules`, {
        token: t.owner,
      })
    ).body;
    expect(defaults.custom).toBe(false);
    const rules = {
      ...defaults.rules,
      patterns: [
        ...defaults.rules.patterns,
        { name: "Payments", level: "high", globs: ["src/payments/**"] },
      ],
    };
    expect((await putRules(t.owner, { rules })).body.code).toBe("mfa_required");
    const bad = await putRules(t.mfa, {
      rules: { ...rules, size: { ...rules.size, highLines: 1 } },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toBe("size.highLines must be at least size.mediumLines");
    const saved = await putRules(t.mfa, { rules });
    expect(saved.status).toBe(200);
    expect(saved.body.custom).toBe(true);

    // Same commit, new rules: assessed again.
    expect(await risk(run.id)).toMatchObject({
      level: "high",
      reasons: [{ rule: "Payments", level: "high", detail: "src/payments/stripe.js" }],
    });
    const audit = (await app.call("GET", `/orgs/${t.orgId}/audit`, { token: t.owner })).body;
    expect((audit.events ?? audit).map((e: { action: string }) => e.action)).toContain(
      "risk.rules_changed",
    );

    // Back to the defaults.
    expect((await putRules(t.mfa, { reset: true })).body.custom).toBe(false);
    expect((await risk(run.id)).level).toBe("low");
  });

  it("falls back to the agent's file list when GitHub cannot list the files", async () => {
    // A new commit on a pull request GitHub does not know: only the agent's paths are judged.
    await app.db
      .update(ticketRuns)
      .set({ prNumber: 999, headSha: "f".repeat(40), changedFiles: ["src/a.js", "infra/main.tf"] })
      .where(eq(ticketRuns.id, runs["T-1"]!));
    const r = await risk(runs["T-1"]!);
    expect(r).toMatchObject({ level: "high", files: 2, linesChanged: null });
    expect(r.note).toMatch(/^Line counts unavailable/);
  });

  it("shows on the trace, and a closed run keeps its last assessment", async () => {
    await app.db
      .update(ticketRuns)
      .set({ status: "merged" })
      .where(eq(ticketRuns.id, runs["T-2"]!));
    expect((await risk(runs["T-2"]!)).level).toBe("high");
    const trace = (
      await app.call("GET", `/orgs/${t.orgId}/tickets/${t.ticket("T-2").id}/trace`, {
        token: t.owner,
      })
    ).body;
    expect(trace.runs[0].risk).toMatchObject({
      level: "high",
      reasons: [
        { rule: "Database migrations" },
        { rule: "CI and infrastructure" },
        { rule: "Dependencies" },
      ],
    });
  });
});
