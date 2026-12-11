import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditService } from "../audit/audit.service.js";
import type { Storage } from "../storage/storage.js";
import { startTestApp } from "../test/test-app.js";
import { ProjectsService } from "./projects.service.js";

describe("projects: audit events and attachment confirmation", () => {
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let owner: string, viewer: string, ownerId: string;
  let orgId: string, projectId: string;
  const base = () => `/orgs/${orgId}/projects/${projectId}`;
  const actions = async () =>
    (await app.call("GET", `/orgs/${orgId}/audit?limit=200`, { token: owner })).body.map(
      (e: { action: string }) => e.action,
    );

  beforeAll(async () => {
    app = await startTestApp();
    owner = await app.token("auth0|owner", { email: "owner@example.com" });
    viewer = await app.token("auth0|viewer", { email: "viewer@example.com" });
    ownerId = (await app.call("GET", "/me", { token: owner })).body.user.id;
    await app.call("GET", "/me", { token: viewer });
    orgId = (
      await app.call("POST", "/orgs", { token: owner, body: { name: "Acme", slug: "acme" } })
    ).body.id;
    await app.call("PUT", `/orgs/${orgId}/members`, {
      token: owner,
      body: { email: "viewer@example.com", role: "viewer" },
    });
    projectId = (
      await app.call("POST", `/orgs/${orgId}/projects`, { token: owner, body: { name: "Shop" } })
    ).body.id;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it("records every projects write with the acting user", async () => {
    await app.call("PATCH", base(), {
      token: owner,
      body: { name: "Shop v2", autonomyMode: "semi_autonomous" },
    });
    const req = await app.call("POST", `${base()}/requirements`, {
      token: owner,
      body: { kind: "functional", body: "Users can pay by card" },
    });
    await app.call("PUT", `${base()}/requirements/${req.body.requirementId}`, {
      token: owner,
      body: { body: "Users can pay by card or UPI" },
    });
    await app.call("PUT", `${base()}/tech-preferences/backend`, {
      token: owner,
      body: { preference: "Go", isHardConstraint: true },
    });

    const events = (await app.call("GET", `/orgs/${orgId}/audit?limit=200`, { token: owner })).body;
    expect(events.slice(0, 5).map((e: { action: string }) => e.action)).toEqual([
      "tech_preference.set",
      "requirement.edited",
      "requirement.added",
      "project.updated",
      "project.created",
    ]);
    for (const e of events.slice(0, 5)) expect(e.actorId).toBe(ownerId);
    expect(events[0].payload).toMatchObject({
      layer: "backend",
      preference: "Go",
      isHardConstraint: true,
    });
    expect(events[1].payload).toMatchObject({ version: 2 });
    expect(events[3].payload.changed).toEqual({
      name: { from: "Shop", to: "Shop v2" },
      autonomyMode: { from: "supervised", to: "semi_autonomous" },
    });
  });

  it("records nothing for rejected writes", async () => {
    const before = (await actions()).length;
    expect((await app.call("PATCH", base(), { token: viewer, body: { name: "x" } })).status).toBe(
      403,
    );
    expect(
      (await app.call("PATCH", base(), { token: owner, body: { status: "bogus" } })).status,
    ).toBe(422);
    expect((await actions()).length).toBe(before);
  });

  it("confirms an upload only when the object exists with the declared size", async () => {
    const created = await app.call("POST", `${base()}/attachments`, {
      token: owner,
      body: { fileName: "spec.pdf", contentType: "application/pdf", sizeBytes: 2048 },
    });
    expect(created.status).toBe(201);
    expect(created.body.attachment.status).toBe("pending");
    const { id, storageKey } = created.body.attachment;
    const confirm = () => app.call("POST", `${base()}/attachments/${id}/confirm`, { token: owner });

    const notYet = await confirm();
    expect(notYet.status).toBe(409);
    expect(notYet.body.code).toBe("not_uploaded");

    app.objects.set(storageKey, 10);
    const mismatch = await confirm();
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.code).toBe("size_mismatch");
    expect(app.objects.has(storageKey)).toBe(false);

    app.objects.set(storageKey, 2048);
    const ok = await confirm();
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("uploaded");
    expect(ok.body.uploadedAt).toBeTruthy();

    const countBefore = (await actions()).filter((a: string) => a === "attachment.uploaded").length;
    expect((await confirm()).status).toBe(200);
    const countAfter = (await actions()).filter((a: string) => a === "attachment.uploaded").length;
    expect(countAfter).toBe(countBefore);

    expect(
      (await app.call("POST", `${base()}/attachments/${id}/confirm`, { token: viewer })).status,
    ).toBe(403);
  });

  it("expires pending attachments and keeps uploaded ones", async () => {
    const deleted: string[] = [];
    const storage: Storage = {
      presignPut: async () => "unused",
      head: async () => null,
      delete: async (key) => {
        deleted.push(key);
      },
      put: async () => undefined,
      presignGet: async () => "unused",
    };
    const pending = await app.call("POST", `${base()}/attachments`, {
      token: owner,
      body: { fileName: "draft.txt", contentType: "text/plain", sizeBytes: 5 },
    });
    const service = new ProjectsService(app.db, storage, new AuditService(app.db));
    expect(await service.expirePendingAttachments(0)).toBe(1);
    expect(deleted).toEqual([pending.body.attachment.storageKey]);

    const list = (await app.call("GET", `${base()}/attachments`, { token: owner })).body;
    expect(list.map((a: { status: string }) => a.status)).toEqual(["uploaded"]);
  });

  it("leaves the audit chain intact", async () => {
    await expect(new AuditService(app.db).verify()).resolves.toMatchObject({ ok: true });
  });
});
