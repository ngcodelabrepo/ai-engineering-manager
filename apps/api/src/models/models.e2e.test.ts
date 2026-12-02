import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestApp } from "../test/test-app.js";
import { SEED_MODELS } from "./seed.js";
import { ModelsService } from "./models.service.js";
import { AuditService } from "../audit/audit.service.js";

describe("model registry and tier policies", () => {
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let owner: string, admin: string, viewer: string, other: string;
  let orgId: string, otherOrgId: string;

  beforeAll(async () => {
    app = await startTestApp();
    owner = await app.token("auth0|owner", { email: "owner@example.com" });
    admin = await app.token("auth0|admin", { email: "admin@example.com" });
    viewer = await app.token("auth0|viewer", { email: "viewer@example.com" });
    other = await app.token("auth0|other", { email: "other@example.com" });
    for (const t of [owner, admin, viewer, other]) await app.call("GET", "/me", { token: t });
    orgId = (await app.call("POST", "/orgs", { token: owner, body: { name: "A", slug: "org-a" } }))
      .body.id;
    otherOrgId = (
      await app.call("POST", "/orgs", { token: other, body: { name: "B", slug: "org-b" } })
    ).body.id;
    for (const [email, role] of [
      ["admin@example.com", "admin"],
      ["viewer@example.com", "viewer"],
    ]) {
      await app.call("PUT", `/orgs/${orgId}/members`, { token: owner, body: { email, role } });
    }
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it("seeds the registry on start-up from the documented models and prices", async () => {
    const res = await app.call("GET", "/models", { token: viewer });
    expect(res.status).toBe(200);
    expect(res.body.map((m: { modelId: string }) => m.modelId).sort()).toEqual(
      SEED_MODELS.map((m) => m.modelId).sort(),
    );
    const haiku = res.body.find((m: { modelId: string }) => m.modelId === "claude-haiku-5-5");
    expect(haiku.pricing).toMatchObject({ inputPerMTok: 0.1, outputPerMTok: 0.5 });
    expect(haiku.pricing.longContext).toMatchObject({
      thresholdTokens: 100_000,
      inputPerMTok: 0.5,
    });
  });

  it("re-seeding is idempotent and never overwrites admin-edited rows", async () => {
    await app.pglite.query(
      "update models.models set display_name = 'Opus (pinned)', source = 'admin' where model_id = 'claude-opus-5-5'",
    );
    const svc = new ModelsService(app.db, new AuditService(app.db));
    await svc.seed();
    await svc.seed();
    const res = await app.call("GET", "/models", { token: viewer });
    expect(res.body).toHaveLength(SEED_MODELS.length);
    expect(
      res.body.find((m: { modelId: string }) => m.modelId === "claude-opus-5-5").displayName,
    ).toBe("Opus (pinned)");
  });

  it("shows the platform default policy for every tier", async () => {
    const res = await app.call("GET", `/orgs/${orgId}/tier-policies`, { token: viewer });
    expect(res.status).toBe(200);
    expect(res.body.map((p: { tier: number; source: string }) => [p.tier, p.source])).toEqual([
      [1, "default"],
      [2, "default"],
      [3, "default"],
      [4, "default"],
    ]);
    expect(res.body[3].models[0]).toBe("anthropic/claude-fable-5-2");
  });

  it("lets the owner override a tier for their organisation only", async () => {
    const res = await app.call("PUT", `/orgs/${orgId}/tier-policies/2`, {
      token: owner,
      body: { models: ["anthropic/claude-opus-5-5"], effort: "high" },
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      tier: 2,
      models: ["anthropic/claude-opus-5-5"],
      effort: "high",
      source: "organization",
    });

    const mine = await app.call("GET", `/orgs/${orgId}/tier-policies`, { token: owner });
    expect(mine.body[1].source).toBe("organization");
    const theirs = await app.call("GET", `/orgs/${otherOrgId}/tier-policies`, { token: other });
    expect(theirs.body[1].source).toBe("default");

    const audit = await app.call("GET", `/orgs/${orgId}/audit`, { token: owner });
    expect(audit.body[0]).toMatchObject({ action: "tier_policy.set", payload: { tier: 2 } });
  });

  it("validates models and effort", async () => {
    const put = (body: unknown) =>
      app.call("PUT", `/orgs/${orgId}/tier-policies/1`, { token: owner, body });
    expect((await put({ models: ["anthropic/nope"], effort: "low" })).status).toBe(422);
    expect((await put({ models: [], effort: "low" })).status).toBe(422);
    expect((await put({ models: ["anthropic/claude-haiku-5-5"], effort: "extreme" })).status).toBe(
      422,
    );
    expect(
      (
        await app.call("PUT", `/orgs/${orgId}/tier-policies/5`, {
          token: owner,
          body: { models: ["anthropic/claude-haiku-5-5"], effort: "low" },
        })
      ).status,
    ).toBe(422);
  });

  it("refuses disabled models and drops them from effective policies", async () => {
    await app.pglite.query(
      "update models.models set status = 'disabled' where model_id = 'claude-fable-5-2'",
    );
    const put = await app.call("PUT", `/orgs/${orgId}/tier-policies/4`, {
      token: owner,
      body: { models: ["anthropic/claude-fable-5-2"], effort: "high" },
    });
    expect(put.status).toBe(422);
    const res = await app.call("GET", `/orgs/${orgId}/tier-policies`, { token: owner });
    expect(res.body[3].models).toEqual(["anthropic/claude-opus-5-5"]);
    await app.pglite.query(
      "update models.models set status = 'active' where model_id = 'claude-fable-5-2'",
    );
  });

  it("only owners change policies", async () => {
    for (const t of [admin, viewer]) {
      const res = await app.call("PUT", `/orgs/${orgId}/tier-policies/1`, {
        token: t,
        body: { models: ["anthropic/claude-haiku-5-5"], effort: "low" },
      });
      expect(res.status).toBe(403);
    }
    expect((await app.call("GET", `/orgs/${orgId}/tier-policies`, { token: other })).status).toBe(
      403,
    );
  });

  it("resets an override back to the platform default", async () => {
    const res = await app.call("DELETE", `/orgs/${orgId}/tier-policies/2`, { token: owner });
    expect(res.status).toBe(200);
    expect(res.body.source).toBe("default");
    expect(
      (await app.call("DELETE", `/orgs/${orgId}/tier-policies/2`, { token: owner })).status,
    ).toBe(404);
  });
});
