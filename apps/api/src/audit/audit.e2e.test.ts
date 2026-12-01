import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestApp } from "../test/test-app.js";
import { AuditService } from "./audit.service.js";

describe("audit log (real Postgres via PGlite)", () => {
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let audit: AuditService;
  let owner: string, admin: string, viewer: string;
  let orgId: string;

  beforeAll(async () => {
    app = await startTestApp();
    audit = new AuditService(app.db);
    owner = await app.token("auth0|owner", { email: "owner@example.com" });
    admin = await app.token("auth0|admin", { email: "admin@example.com" });
    viewer = await app.token("auth0|viewer", { email: "viewer@example.com" });
    for (const t of [owner, admin, viewer]) await app.call("GET", "/me", { token: t });
    orgId = (
      await app.call("POST", "/orgs", { token: owner, body: { name: "Acme", slug: "acme" } })
    ).body.id;
    await app.call("PUT", `/orgs/${orgId}/members`, {
      token: owner,
      body: { email: "admin@example.com", role: "admin" },
    });
    await app.call("PUT", `/orgs/${orgId}/members`, {
      token: owner,
      body: { email: "viewer@example.com", role: "viewer" },
    });
    await app.call("PUT", `/orgs/${orgId}/members`, {
      token: admin,
      body: { email: "viewer@example.com", role: "approver" },
    });
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it("records org and membership changes with the acting user, newest first", async () => {
    const res = await app.call("GET", `/orgs/${orgId}/audit`, { token: owner });
    expect(res.status).toBe(200);
    expect(res.body.map((e: { action: string }) => e.action)).toEqual([
      "member.role_changed",
      "member.added",
      "member.added",
      "org.created",
    ]);
    expect(res.body[0].payload).toMatchObject({ role: "approver", previousRole: "viewer" });
    const me = await app.call("GET", "/me", { token: admin });
    expect(res.body[0].actorId).toBe(me.body.user.id);
  });

  it("lets owners and admins read the log, not approvers or viewers", async () => {
    expect((await app.call("GET", `/orgs/${orgId}/audit`, { token: admin })).status).toBe(200);
    expect((await app.call("GET", `/orgs/${orgId}/audit`, { token: viewer })).status).toBe(403);
  });

  it("does not record anything when the change itself is rejected", async () => {
    const before = (await app.call("GET", `/orgs/${orgId}/audit`, { token: owner })).body.length;
    const res = await app.call("PUT", `/orgs/${orgId}/members`, {
      token: owner,
      body: { email: "owner@example.com", role: "viewer" },
    });
    expect(res.status).toBe(409);
    const after = (await app.call("GET", `/orgs/${orgId}/audit`, { token: owner })).body.length;
    expect(after).toBe(before);
  });

  it("verifies an intact chain", async () => {
    await expect(audit.verify()).resolves.toEqual({ ok: true, checked: 4 });
  });

  it("keeps the chain intact under many appends", async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        app.db.transaction((tx) =>
          audit.append(tx, {
            actor: { type: "system", id: "test" },
            action: "test.burst",
            subject: { type: "test", id: String(i) },
            payload: { i },
          }),
        ),
      ),
    );
    await expect(audit.verify()).resolves.toEqual({ ok: true, checked: 24 });
  });

  it("rejects UPDATE, DELETE and TRUNCATE at the database level", async () => {
    await expect(
      app.pglite.query("update audit.audit_events set action = 'x' where seq = 1"),
    ).rejects.toThrow(/append-only/);
    await expect(app.pglite.query("delete from audit.audit_events where seq = 1")).rejects.toThrow(
      /append-only/,
    );
    await expect(app.pglite.query("truncate audit.audit_events")).rejects.toThrow(/append-only/);
  });

  it("detects a row changed while the protection was switched off", async () => {
    await app.pglite.exec(`
      alter table audit.audit_events disable trigger audit_events_no_update_delete;
      update audit.audit_events set payload = '{"role":"owner"}' where seq = 2;
      alter table audit.audit_events enable trigger audit_events_no_update_delete;
    `);
    await expect(audit.verify()).resolves.toMatchObject({
      ok: false,
      brokenAt: 2,
      reason: "row content was changed",
    });
  });

  it("detects a deleted row", async () => {
    const fresh = await startTestApp();
    try {
      const svc = new AuditService(fresh.db);
      for (let i = 0; i < 3; i++) {
        await fresh.db.transaction((tx) =>
          svc.append(tx, {
            actor: { type: "system", id: "t" },
            action: "a",
            subject: { type: "t", id: String(i) },
          }),
        );
      }
      await fresh.pglite.exec(`
        alter table audit.audit_events disable trigger audit_events_no_update_delete;
        delete from audit.audit_events where seq = 2;
        alter table audit.audit_events enable trigger audit_events_no_update_delete;
      `);
      await expect(svc.verify()).resolves.toMatchObject({
        ok: false,
        brokenAt: 3,
        reason: "previous hash does not match",
      });
    } finally {
      await fresh.close();
    }
  });
});
