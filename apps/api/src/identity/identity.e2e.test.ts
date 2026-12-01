import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestApp } from "../test/test-app.js";

describe("identity API (real Postgres via PGlite, local token issuer)", () => {
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let owner: string, approver: string, approverMfa: string, viewer: string, outsider: string;
  let orgId: string;

  beforeAll(async () => {
    app = await startTestApp();
    owner = await app.token("auth0|owner", { email: "owner@example.com", name: "Owner" });
    approver = await app.token("auth0|approver", { email: "approver@example.com" });
    approverMfa = await app.token("auth0|approver", {
      email: "approver@example.com",
      amr: ["mfa"],
    });
    viewer = await app.token("auth0|viewer", { email: "viewer@example.com" });
    outsider = await app.token("auth0|outsider", { email: "outsider@example.com" });
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it("serves health without login", async () => {
    expect((await app.call("GET", "/health")).status).toBe(200);
  });

  it("denies every other route without a valid token", async () => {
    expect((await app.call("GET", "/me")).status).toBe(401);
    const bad = await app.call("GET", "/me", { token: "nope" });
    expect(bad.status).toBe(401);
    expect(bad.body.code).toBe("invalid_token");
  });

  it("provisions the user on first request", async () => {
    const res = await app.call("GET", "/me", { token: owner });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe("owner@example.com");
    expect(res.body.organizations).toEqual([]);
    // Same subject again does not create a second user.
    const again = await app.call("GET", "/me", { token: owner });
    expect(again.body.user.id).toBe(res.body.user.id);
  });

  it("creates an organisation with the caller as owner", async () => {
    const res = await app.call("POST", "/orgs", {
      token: owner,
      body: { name: "NGCodeLab", slug: "ngcodelab" },
    });
    expect(res.status).toBe(201);
    orgId = res.body.id;
    const me = await app.call("GET", "/me", { token: owner });
    expect(me.body.organizations).toMatchObject([{ id: orgId, role: "owner" }]);
  });

  it("rejects a duplicate or malformed slug", async () => {
    const dup = await app.call("POST", "/orgs", {
      token: owner,
      body: { name: "x", slug: "ngcodelab" },
    });
    expect(dup.status).toBe(409);
    const bad = await app.call("POST", "/orgs", {
      token: owner,
      body: { name: "x", slug: "Bad Slug" },
    });
    expect(bad.status).toBe(422);
  });

  it("lets the owner add members who have signed in, with roles", async () => {
    await app.call("GET", "/me", { token: approver });
    await app.call("GET", "/me", { token: viewer });
    const unknown = await app.call("PUT", `/orgs/${orgId}/members`, {
      token: owner,
      body: { email: "nobody@example.com", role: "viewer" },
    });
    expect(unknown.status).toBe(404);

    for (const [email, role] of [
      ["approver@example.com", "approver"],
      ["viewer@example.com", "viewer"],
    ]) {
      const res = await app.call("PUT", `/orgs/${orgId}/members`, {
        token: owner,
        body: { email, role },
      });
      expect(res.status).toBe(200);
      expect(res.body.role).toBe(role);
    }
    const list = await app.call("GET", `/orgs/${orgId}/members`, { token: viewer });
    expect(list.status).toBe(200);
    expect(list.body.map((m: { role: string }) => m.role).sort()).toEqual([
      "approver",
      "owner",
      "viewer",
    ]);
  });

  it("enforces roles: approver and viewer cannot manage members; outsiders see nothing", async () => {
    for (const t of [approverMfa, viewer]) {
      const res = await app.call("PUT", `/orgs/${orgId}/members`, {
        token: t,
        body: { email: "viewer@example.com", role: "owner" },
      });
      expect(res.status).toBe(403);
    }
    expect((await app.call("GET", `/orgs/${orgId}/members`, { token: outsider })).status).toBe(403);
  });

  it("requires MFA for approvals, and the approver role", async () => {
    const noMfa = await app.call("POST", `/test/orgs/${orgId}/approve`, { token: approver });
    expect(noMfa.status).toBe(403);
    expect(noMfa.body.code).toBe("mfa_required");

    const withMfa = await app.call("POST", `/test/orgs/${orgId}/approve`, { token: approverMfa });
    expect(withMfa.status).toBe(201);

    const viewerMfa = await app.token("auth0|viewer", { amr: ["mfa"] });
    const res = await app.call("POST", `/test/orgs/${orgId}/approve`, { token: viewerMfa });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("forbidden");
  });

  it("never leaves an organisation without an owner", async () => {
    const demote = await app.call("PUT", `/orgs/${orgId}/members`, {
      token: owner,
      body: { email: "owner@example.com", role: "admin" },
    });
    expect(demote.status).toBe(409);
    const me = await app.call("GET", "/me", { token: owner });
    const remove = await app.call("DELETE", `/orgs/${orgId}/members/${me.body.user.id}`, {
      token: owner,
    });
    expect(remove.status).toBe(409);
  });
});
