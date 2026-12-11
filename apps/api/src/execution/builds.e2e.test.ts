import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository, projectWithPlan } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";
import { BuildsService } from "./builds.service.js";
import { ticketRuns } from "./execution.schema.js";

/** MD-2: storing, listing, downloading and expiring a run's builds, and telling the PR. */
describe("build artifacts", () => {
  const gh = new FakeGitHub();
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let t: Awaited<ReturnType<typeof projectWithPlan>>;

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [
      { id: 9001, name: "app", files: { "pubspec.yaml": "name: app\n" } },
    ]);
    await gh.start();
    app = await startTestApp({ githubApp: gh });
    t = await projectWithPlan(app);
    await linkRepository(app, t, 101, 9001);
  });
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  async function run(prNumber: number | null) {
    const [row] = await app.db
      .insert(ticketRuns)
      .values({
        orgId: t.orgId,
        projectId: t.projectId,
        ticketId: t.ticket("T-1").id,
        attempt: 1,
        status: "pr_opened",
        mode: "scripted",
        model: "scripted",
        branch: "ai/t-1",
        prNumber,
        headSha: "abc1234def",
      })
      .returning();
    return row!;
  }

  it("stores an APK with its size and SHA-256, lists it and gives a short-lived link", async () => {
    const builds = app.get<BuildsService>(BuildsService);
    const r = await run(7);
    const apk = Buffer.from("PK fake apk bytes");
    const stored = await builds.storeApk(r, apk);
    expect(stored).toMatchObject({
      kind: "apk",
      name: "app-debug.apk",
      sizeBytes: apk.length,
      sha256: createHash("sha256").update(apk).digest("hex"),
    });
    expect(stored.storageKey).toBe(`builds/${t.orgId}/${r.id}/${stored.id}/app-debug.apk`);
    expect(app.bodies.get(stored.storageKey)).toEqual(apk);
    // 14 days by default.
    expect(stored.expiresAt.getTime() - Date.now()).toBeGreaterThan(13.9 * 86_400_000);

    const list = await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${r.id}/builds`, {
      token: t.owner,
    });
    expect(list.body).toEqual([expect.objectContaining({ id: stored.id, sha256: stored.sha256 })]);
    expect(list.body[0]).not.toHaveProperty("storageKey");

    const dl = await app.call("GET", `/orgs/${t.orgId}/builds/${stored.id}/download`, {
      token: t.owner,
    });
    expect(dl.body).toMatchObject({ expiresInSeconds: 900, name: "app-debug.apk" });
    expect(dl.body.url).toContain(stored.storageKey);
    // Outsiders get nothing.
    const outsider = await app.token("auth0|outsider", { email: "o@example.com" });
    await app.call("GET", "/me", { token: outsider });
    expect(
      (await app.call("GET", `/orgs/${t.orgId}/builds/${stored.id}/download`, { token: outsider }))
        .status,
    ).toBe(403);
  });

  it("comments on the pull request with a link to the run, not the file", async () => {
    const builds = app.get<BuildsService>(BuildsService);
    const r = await run(9);
    const stored = await builds.storeApk(r, Buffer.from("another apk"));
    await builds.commentOnPullRequest(r, stored);
    const comment = gh.comments.at(-1)!;
    expect(comment.number).toBe(9);
    expect(comment.body).toContain("Debug APK built");
    expect(comment.body).toContain(stored.sha256);
    expect(comment.body).toContain(`/orgs/${t.orgId}/ticket-runs/${r.id}`);
    expect(comment.body).not.toContain(stored.storageKey);
  });

  it("removes expired builds from storage and refuses their download", async () => {
    const builds = app.get<BuildsService>(BuildsService);
    const r = await run(null);
    const stored = await builds.storeApk(r, Buffer.from("old apk"));
    const later = new Date(Date.now() + 15 * 86_400_000);
    expect(await builds.removeExpired(later)).toBeGreaterThanOrEqual(1);
    expect(app.bodies.has(stored.storageKey)).toBe(false);
    const dl = await app.call("GET", `/orgs/${t.orgId}/builds/${stored.id}/download`, {
      token: t.owner,
    });
    expect(dl.status).toBe(410);
    const list = await app.call("GET", `/orgs/${t.orgId}/ticket-runs/${r.id}/builds`, {
      token: t.owner,
    });
    expect(list.body[0].deletedAt).not.toBeNull();
  });
});
