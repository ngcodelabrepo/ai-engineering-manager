import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestApp } from "../test/test-app.js";

describe("projects API (real Postgres via PGlite)", () => {
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let owner: string, viewer: string, outsider: string;
  let orgId: string, otherOrgId: string, projectId: string;

  beforeAll(async () => {
    app = await startTestApp();
    owner = await app.token("auth0|p-owner", { email: "p-owner@example.com" });
    viewer = await app.token("auth0|p-viewer", { email: "p-viewer@example.com" });
    outsider = await app.token("auth0|p-outsider", { email: "p-outsider@example.com" });

    orgId = (
      await app.call("POST", "/orgs", { token: owner, body: { name: "Acme", slug: "acme" } })
    ).body.id;
    await app.call("GET", "/me", { token: viewer });
    await app.call("PUT", `/orgs/${orgId}/members`, {
      token: owner,
      body: { email: "p-viewer@example.com", role: "viewer" },
    });
    otherOrgId = (
      await app.call("POST", "/orgs", {
        token: outsider,
        body: { name: "Other", slug: "other-org" },
      })
    ).body.id;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  const base = () => `/orgs/${orgId}/projects`;

  it("creates, lists, gets and updates a project", async () => {
    const created = await app.call("POST", base(), {
      token: owner,
      body: { name: "Food delivery app", description: "Orders and couriers" },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      name: "Food delivery app",
      autonomyMode: "supervised",
      status: "draft",
    });
    projectId = created.body.id;

    const list = await app.call("GET", base(), { token: viewer });
    expect(list.status).toBe(200);
    expect(list.body.map((p: { id: string }) => p.id)).toEqual([projectId]);

    const got = await app.call("GET", `${base()}/${projectId}`, { token: viewer });
    expect(got.body.description).toBe("Orders and couriers");

    const updated = await app.call("PATCH", `${base()}/${projectId}`, {
      token: owner,
      body: { status: "active", autonomyMode: "semi_autonomous" },
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ status: "active", autonomyMode: "semi_autonomous" });
  });

  it("validates input", async () => {
    expect((await app.call("POST", base(), { token: owner, body: {} })).status).toBe(422);
    const badMode = await app.call("PATCH", `${base()}/${projectId}`, {
      token: owner,
      body: { autonomyMode: "yolo" },
    });
    expect(badMode.status).toBe(422);
  });

  it("versions requirements: an edit adds v2 and keeps v1", async () => {
    const add = await app.call("POST", `${base()}/${projectId}/requirements`, {
      token: owner,
      body: { kind: "functional", body: "Customers can place an order" },
    });
    expect(add.status).toBe(201);
    expect(add.body.version).toBe(1);
    const requirementId = add.body.requirementId;

    await app.call("POST", `${base()}/${projectId}/requirements`, {
      token: owner,
      body: { kind: "non_functional", body: "p95 checkout under 500 ms" },
    });

    const edit = await app.call("PUT", `${base()}/${projectId}/requirements/${requirementId}`, {
      token: owner,
      body: { body: "Customers can place and cancel an order" },
    });
    expect(edit.status).toBe(200);
    expect(edit.body).toMatchObject({ requirementId, version: 2, kind: "functional" });

    const list = await app.call("GET", `${base()}/${projectId}/requirements`, { token: viewer });
    expect(list.body).toHaveLength(2);
    const current = list.body.find(
      (r: { requirementId: string }) => r.requirementId === requirementId,
    );
    expect(current).toMatchObject({ version: 2, body: "Customers can place and cancel an order" });

    const history = await app.call(
      "GET",
      `${base()}/${projectId}/requirements/${requirementId}/history`,
      { token: viewer },
    );
    expect(history.body.map((r: { version: number; body: string }) => [r.version, r.body])).toEqual(
      [
        [1, "Customers can place an order"],
        [2, "Customers can place and cancel an order"],
      ],
    );
  });

  it("stores the hard-constraint flag on tech preferences and upserts per layer", async () => {
    const put = await app.call("PUT", `${base()}/${projectId}/tech-preferences/backend`, {
      token: owner,
      body: { preference: "Go", isHardConstraint: true },
    });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ layer: "backend", preference: "Go", isHardConstraint: true });

    await app.call("PUT", `${base()}/${projectId}/tech-preferences/mobile`, {
      token: owner,
      body: { preference: "Flutter" },
    });
    // Second PUT on the same layer replaces it instead of adding a row.
    await app.call("PUT", `${base()}/${projectId}/tech-preferences/mobile`, {
      token: owner,
      body: { preference: "Flutter 3", isHardConstraint: false },
    });

    const list = await app.call("GET", `${base()}/${projectId}/tech-preferences`, {
      token: viewer,
    });
    expect(
      list.body.map((p: { layer: string; preference: string; isHardConstraint: boolean }) => [
        p.layer,
        p.preference,
        p.isHardConstraint,
      ]),
    ).toEqual([
      ["backend", "Go", true],
      ["mobile", "Flutter 3", false],
    ]);

    const badLayer = await app.call("PUT", `${base()}/${projectId}/tech-preferences/quantum`, {
      token: owner,
      body: { preference: "x" },
    });
    expect(badLayer.status).toBe(422);
  });

  it("records attachments and returns a presigned upload URL", async () => {
    const res = await app.call("POST", `${base()}/${projectId}/attachments`, {
      token: owner,
      body: { fileName: "spec v2.pdf", contentType: "application/pdf", sizeBytes: 1024 },
    });
    expect(res.status).toBe(201);
    expect(res.body.uploadUrl).toMatch(
      /^https:\/\/storage\.test\/orgs\/.+\/spec_v2\.pdf\?signature=fake$/,
    );
    expect(res.body.attachment).toMatchObject({ fileName: "spec v2.pdf", sizeBytes: 1024 });
    expect(app.presigned.at(-1)).toMatchObject({ contentType: "application/pdf", sizeBytes: 1024 });

    const list = await app.call("GET", `${base()}/${projectId}/attachments`, { token: viewer });
    expect(list.body).toHaveLength(1);

    const tooBig = await app.call("POST", `${base()}/${projectId}/attachments`, {
      token: owner,
      body: { fileName: "big.zip", contentType: "application/zip", sizeBytes: 60 * 1024 * 1024 },
    });
    expect(tooBig.status).toBe(422);
  });

  it("enforces access: viewers cannot write, outsiders cannot read", async () => {
    const writes: Array<[string, string, unknown]> = [
      ["POST", base(), { name: "x" }],
      ["PATCH", `${base()}/${projectId}`, { name: "x" }],
      ["POST", `${base()}/${projectId}/requirements`, { kind: "functional", body: "x" }],
      ["PUT", `${base()}/${projectId}/tech-preferences/backend`, { preference: "x" }],
      [
        "POST",
        `${base()}/${projectId}/attachments`,
        { fileName: "a", contentType: "text/plain", sizeBytes: 1 },
      ],
    ];
    for (const [method, path, body] of writes) {
      expect((await app.call(method, path, { token: viewer, body })).status).toBe(403);
    }
    expect((await app.call("GET", base(), { token: outsider })).status).toBe(403);
    expect((await app.call("GET", `${base()}/${projectId}`, { token: outsider })).status).toBe(403);
  });

  it("hides projects from other organisations (404, not a leak)", async () => {
    const res = await app.call("GET", `/orgs/${otherOrgId}/projects/${projectId}`, {
      token: outsider,
    });
    expect(res.status).toBe(404);
    const req = await app.call("GET", `/orgs/${otherOrgId}/projects/${projectId}/requirements`, {
      token: outsider,
    });
    expect(req.status).toBe(404);
    expect((await app.call("GET", `${base()}/not-a-uuid`, { token: viewer })).status).toBe(404);
  });
});
