import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditService } from "../audit/audit.service.js";
import { ModelsService } from "../models/models.service.js";
import { startTestApp } from "../test/test-app.js";
import { AllocationService } from "./allocation.service.js";

describe("allocation service (real Postgres via PGlite)", () => {
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let service: AllocationService;
  let owner: string, viewer: string;
  let orgId: string;

  beforeAll(async () => {
    app = await startTestApp();
    service = new AllocationService(app.db, new ModelsService(app.db, new AuditService(app.db)));
    owner = await app.token("auth0|owner", { email: "owner@example.com" });
    viewer = await app.token("auth0|viewer", { email: "viewer@example.com" });
    for (const t of [owner, viewer]) await app.call("GET", "/me", { token: t });
    orgId = (await app.call("POST", "/orgs", { token: owner, body: { name: "A", slug: "org-a" } }))
      .body.id;
    await app.call("PUT", `/orgs/${orgId}/members`, {
      token: owner,
      body: { email: "viewer@example.com", role: "viewer" },
    });
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it("previews a decision with model, fallbacks, effort and reasons", async () => {
    const res = await app.call("POST", `/orgs/${orgId}/allocations/preview`, {
      token: viewer,
      body: { responsibility: "solution_architecture" },
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      tier: 4,
      model: "anthropic/claude-fable-5-2",
      fallbacks: ["anthropic/claude-opus-5-5"],
      effort: "high",
      humanApprovalRequired: false,
    });
    expect(res.body.id).toBeUndefined();
    expect(res.body.reasons.at(-1)).toMatch(/tier 4 policy \(default\)/);
  });

  it("puts the reviewer one tier above the implementer, end to end", async () => {
    const impl = await service.allocate(orgId, {
      responsibility: "feature_implementation",
      complexity: "high",
    });
    const review = await service.allocate(orgId, {
      responsibility: "code_review",
      implementerTier: impl.tier,
    });
    expect(impl.tier).toBe(3);
    expect(impl.model).toBe("anthropic/claude-opus-5-5");
    expect(review.tier).toBe(4);
    expect(review.model).toBe("anthropic/claude-fable-5-2");
  });

  it("follows the organisation's tier override and raises effort on retries", async () => {
    await app.call("PUT", `/orgs/${orgId}/tier-policies/2`, {
      token: owner,
      body: { models: ["anthropic/claude-opus-5-5"], effort: "medium" },
    });
    const first = await service.allocate(orgId, { responsibility: "simple_bug_fix" });
    const retry = await service.allocate(orgId, { responsibility: "simple_bug_fix", attempt: 2 });
    expect(first).toMatchObject({ tier: 2, model: "anthropic/claude-opus-5-5", effort: "medium" });
    expect(retry).toMatchObject({ tier: 2, effort: "high" });
    expect(retry.reasons.join(" ")).toMatch(/organization/);
  });

  it("stores every allocation with its inputs and reasons", async () => {
    const a = await service.allocate(
      orgId,
      { responsibility: "simple_bug_fix", securitySensitive: true },
      { type: "ticket", id: "T-1" },
    );
    const res = await app.call("GET", `/orgs/${orgId}/allocations`, { token: owner });
    expect(res.status).toBe(200);
    const row = res.body.find((r: { id: string }) => r.id === a.id);
    expect(row).toMatchObject({
      responsibility: "simple_bug_fix",
      tier: 3,
      subjectType: "ticket",
      subjectId: "T-1",
      input: { securitySensitive: true },
    });
    expect(row.reasons.some((r: string) => r.includes("security-sensitive"))).toBe(true);
  });

  it("only owners and admins read stored decisions", async () => {
    expect((await app.call("GET", `/orgs/${orgId}/allocations`, { token: viewer })).status).toBe(
      403,
    );
  });

  it("validates input", async () => {
    const preview = (body: unknown) =>
      app.call("POST", `/orgs/${orgId}/allocations/preview`, { token: owner, body });
    expect((await preview({ responsibility: "make_coffee" })).status).toBe(422);
    expect((await preview({ responsibility: "code_review" })).status).toBe(422);
    expect((await preview({ responsibility: "simple_bug_fix", attempt: 0 })).status).toBe(422);
  });

  it("fails clearly when a tier has no active model", async () => {
    await app.pglite.query(
      "update models.models set status = 'disabled' where model_id = 'claude-haiku-5-5'",
    );
    const res = await app.call("POST", `/orgs/${orgId}/allocations/preview`, {
      token: owner,
      body: { responsibility: "ticket_formatting" },
    });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/no active model configured for tier 1/);
  });
});
