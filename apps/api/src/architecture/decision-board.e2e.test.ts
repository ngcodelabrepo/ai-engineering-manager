import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { startTestApp } from "../test/test-app.js";
import { PLANNING_RUNNER } from "../planning/runner.js";
import { WORKFLOW_RUNNER, type InProcessRunner } from "./runner.js";

type Decision = {
  id: string;
  category: string;
  status: string;
  recommended: string;
  selected: string | null;
  decidedBy: string | null;
  source: string;
  dependsOn: string[];
  options: { technology: string }[];
};

describe("decision board", () => {
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let owner: string, ownerMfa: string, approverMfa: string, viewer: string;
  let orgId: string, projectId: string, base: string;

  async function generate(): Promise<string> {
    const res = await app.call("POST", `${base}/architecture`, { token: owner });
    expect(res.status).toBe(202);
    await app.get<InProcessRunner>(WORKFLOW_RUNNER).last;
    return res.body.id;
  }
  async function version(id: string, token = owner) {
    return (await app.call("GET", `/orgs/${orgId}/architecture-versions/${id}`, { token }))
      .body as {
      status: string;
      lockedAt: string | null;
      approvedBy: string | null;
      decisions: Decision[];
      adrs: { number: number; title: string; body: string }[];
    };
  }
  const decisionUrl = (v: string, d: string, action: string) =>
    `/orgs/${orgId}/architecture-versions/${v}/decisions/${d}/${action}`;

  beforeAll(async () => {
    app = await startTestApp();
    owner = await app.token("auth0|owner", { email: "owner@example.com" });
    ownerMfa = await app.token("auth0|owner", { email: "owner@example.com", amr: ["mfa"] });
    approverMfa = await app.token("auth0|approver", {
      email: "approver@example.com",
      amr: ["mfa"],
    });
    viewer = await app.token("auth0|viewer", { email: "viewer@example.com" });
    for (const t of [owner, approverMfa, viewer]) await app.call("GET", "/me", { token: t });
    orgId = (await app.call("POST", "/orgs", { token: owner, body: { name: "A", slug: "org-a" } }))
      .body.id;
    for (const [email, role] of [
      ["approver@example.com", "approver"],
      ["viewer@example.com", "viewer"],
    ]) {
      await app.call("PUT", `/orgs/${orgId}/members`, { token: owner, body: { email, role } });
    }
    projectId = (
      await app.call("POST", `/orgs/${orgId}/projects`, { token: owner, body: { name: "Shop" } })
    ).body.id;
    base = `/orgs/${orgId}/projects/${projectId}`;
    await app.call("POST", `${base}/requirements`, {
      token: owner,
      body: { kind: "functional", body: "Customers order food" },
    });
    await app.call("PUT", `${base}/tech-preferences/mobile`, {
      token: owner,
      body: { preference: "Flutter", isHardConstraint: true },
    });
  }, 60_000);
  afterAll(async () => {
    await app?.close();
  });

  let v1: string;

  it("refuses ticket generation before an architecture is locked", async () => {
    const none = await app.call("POST", `${base}/plan`, { token: owner });
    expect(none.status).toBe(409);
    expect(none.body.code).toBe("architecture_not_locked");
    v1 = await generate();
    const draft = await app.call("POST", `${base}/plan`, { token: owner });
    expect(draft.status).toBe(409);
  });

  it("never shows an AI recommendation as approved", async () => {
    const v = await version(v1);
    expect(v.status).toBe("draft");
    expect(v.decisions.length).toBeGreaterThan(0);
    for (const d of v.decisions) {
      expect(d.status).toBe("proposed");
      expect(d.decidedBy).toBeNull();
      expect(d.selected).toBeNull();
    }
    // Even a direct write cannot mark a decision approved without the deciding person.
    const err = await app.db
      .execute(sql`update architecture.decisions set status = 'approved' where version_id = ${v1}`)
      .then(
        () => null,
        (e: Error & { cause?: Error }) => e,
      );
    expect(String(err?.cause?.message ?? err?.message)).toMatch(/approved_by_a_person/);
  });

  it("requires the decision:approve permission with MFA", async () => {
    const d = (await version(v1)).decisions[0]!;
    expect(
      (await app.call("POST", decisionUrl(v1, d.id, "approve"), { token: viewer })).status,
    ).toBe(403);
    const noMfa = await app.call("POST", decisionUrl(v1, d.id, "approve"), { token: owner });
    expect(noMfa.status).toBe(403);
    expect(noMfa.body.code).toBe("mfa_required");
  });

  it("approves, rejects with a note, and refuses options that were not proposed", async () => {
    const all = (await version(v1)).decisions;
    const first = all.find((d) => d.source === "ai")!;
    const fixed = all.find((d) => d.source === "user")!;
    const fixedReject = await app.call("POST", decisionUrl(v1, fixed.id, "reject"), {
      token: approverMfa,
      body: { note: "no" },
    });
    expect(fixedReject.status).toBe(422);
    const bogus = await app.call("POST", decisionUrl(v1, first.id, "approve"), {
      token: ownerMfa,
      body: { selected: "COBOL on mainframes" },
    });
    expect(bogus.status).toBe(422);

    const noNote = await app.call("POST", decisionUrl(v1, first.id, "reject"), {
      token: approverMfa,
      body: {},
    });
    expect(noNote.status).toBe(422);
    const rejected = await app.call("POST", decisionUrl(v1, first.id, "reject"), {
      token: approverMfa,
      body: { note: "Too costly to run" },
    });
    expect(rejected.status).toBe(200);
    expect(rejected.body).toMatchObject({ status: "rejected", note: "Too costly to run" });

    const ok = await app.call("POST", decisionUrl(v1, first.id, "approve"), { token: approverMfa });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: "approved", selected: first.recommended });
    expect(ok.body.decidedBy).toBeTruthy();
  });

  it("keeps hard constraints fixed", async () => {
    const fixed = (await version(v1)).decisions.find((d) => d.source === "user")!;
    expect(fixed.recommended).toBe("Flutter");
    const other = fixed.options.find((o) => o.technology !== "Flutter");
    if (other) {
      const res = await app.call("POST", decisionUrl(v1, fixed.id, "approve"), {
        token: ownerMfa,
        body: { selected: other.technology },
      });
      expect(res.status).toBe(422);
    }
  });

  it("reopens dependent decisions when the owner picks another option", async () => {
    const all = (await version(v1)).decisions;
    const target = all.find((d) => d.source === "ai")!;
    const depId = crypto.randomUUID();
    await app.db.execute(sql`
      insert into architecture.decisions (id, version_id, category, title, context, source, recommended, rationale)
      values (${depId}, ${v1}, 'cache', 'Cache', 'ctx', 'ai', 'Redis', 'why')`);
    await app.db.execute(sql`
      insert into architecture.decision_options
        (id, decision_id, position, technology, summary, advantages, disadvantages, scalability, performance,
         security, operational_complexity, cost, compatibility, recommended)
      values (gen_random_uuid(), ${depId}, 0, 'Redis', 's', '{}', '{}', 's', 'p', 'sec', 'o', 'c', 'co', true)`);
    const dependent = { id: depId, category: "cache" };
    // Arrange a known dependency and a second option, independent of the fake model's output.
    await app.db.execute(
      sql`update architecture.decisions set depends_on = array[${target.category}]::text[] where id = ${depId}`,
    );
    await app.db.execute(sql`
      insert into architecture.decision_options
        (id, decision_id, position, technology, summary, advantages, disadvantages, scalability, performance,
         security, operational_complexity, cost, compatibility, recommended)
      values (gen_random_uuid(), ${target.id}, 99, 'Alternative X', 's', '{}', '{}', 's', 'p', 'sec', 'o', 'c', 'co', false)`);
    expect(
      (await app.call("POST", decisionUrl(v1, dependent.id, "approve"), { token: ownerMfa }))
        .status,
    ).toBe(200);

    const res = await app.call("POST", decisionUrl(v1, target.id, "approve"), {
      token: ownerMfa,
      body: { selected: "alternative x" },
    });
    expect(res.status).toBe(200);
    expect(res.body.selected).toBe("Alternative X");
    expect(res.body.reopened).toContain(dependent.category);
    const after = (await version(v1)).decisions.find((d) => d.id === dependent.id)!;
    expect(after).toMatchObject({ status: "proposed", decidedBy: null });
  });

  it("only approves the architecture once every decision is approved", async () => {
    const early = await app.call("POST", `/orgs/${orgId}/architecture-versions/${v1}/approve`, {
      token: ownerMfa,
    });
    expect(early.status).toBe(409);
    expect(early.body.code).toBe("decisions_pending");

    for (const d of (await version(v1)).decisions) {
      if (d.status === "approved") continue;
      const res = await app.call("POST", decisionUrl(v1, d.id, "approve"), { token: ownerMfa });
      expect(res.status).toBe(200);
    }
    const noMfa = await app.call("POST", `/orgs/${orgId}/architecture-versions/${v1}/approve`, {
      token: owner,
    });
    expect(noMfa.status).toBe(403);
    const res = await app.call("POST", `/orgs/${orgId}/architecture-versions/${v1}/approve`, {
      token: ownerMfa,
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("approved");
    expect(res.body.lockedAt).toBeTruthy();
  });

  it("writes one ADR per decision and locks the version", async () => {
    const v = await version(v1, viewer);
    expect(v.adrs).toHaveLength(v.decisions.length);
    expect(v.adrs[0]!.body).toMatch(/^# ADR-1: /);
    expect(v.adrs[0]!.body).toContain("## Alternatives considered");
    expect(v.adrs[0]!.body).toContain("Approved by: owner@example.com");
    const list = await app.call("GET", `/orgs/${orgId}/architecture-versions/${v1}/adrs`, {
      token: viewer,
    });
    expect(list.body).toHaveLength(v.decisions.length);

    const d = v.decisions[0]!;
    const edit = await app.call("POST", decisionUrl(v1, d.id, "reject"), {
      token: ownerMfa,
      body: { note: "x" },
    });
    expect(edit.status).toBe(409);
    expect(edit.body.code).toBe("locked");
  });

  it("lets planning past the guard once locked", async () => {
    const res = await app.call("POST", `${base}/plan`, { token: owner });
    expect(res.status).toBe(202);
    expect(res.body.architectureVersionId).toBe(v1);
    await app.get<{ last: Promise<unknown> }>(PLANNING_RUNNER).last;
  });

  it("supersedes the previous approved version, keeping one approved per project", async () => {
    const v2 = await generate();
    for (const d of (await version(v2)).decisions) {
      await app.call("POST", decisionUrl(v2, d.id, "approve"), { token: ownerMfa });
    }
    const res = await app.call("POST", `/orgs/${orgId}/architecture-versions/${v2}/approve`, {
      token: ownerMfa,
    });
    expect(res.status).toBe(200);
    expect((await version(v1)).status).toBe("superseded");
    expect((await version(v2)).status).toBe("approved");

    const audit = await app.call("GET", `/orgs/${orgId}/audit`, { token: owner });
    const actions = (audit.body.items ?? audit.body).map((e: { action: string }) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining(["decision.approved", "decision.rejected", "architecture.approved"]),
    );
  });
});
