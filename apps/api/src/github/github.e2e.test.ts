import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeGitHub } from "../test/fake-github.js";
import { startTestApp } from "../test/test-app.js";

const secret = randomBytes(32).toString("hex");

describe("GitHub App: install, link, webhooks", () => {
  const gh = new FakeGitHub();
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let owner: string, mfa: string, adminMfa: string, viewer: string;
  let orgId: string, projectId: string, project2: string, installationId: string;

  async function installState(token = mfa) {
    const res = await app.call("POST", `/orgs/${orgId}/github/install`, { token });
    return new URL(res.body.url).searchParams.get("state")!;
  }
  function deliver(
    event: string,
    payload: object,
    id = randomBytes(8).toString("hex"),
    sig?: string,
  ) {
    const body = JSON.stringify(payload);
    return fetch(`${app.base}/github/webhooks`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": event,
        "x-github-delivery": id,
        "x-hub-signature-256":
          sig ?? `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
      },
      body,
    });
  }

  beforeAll(async () => {
    gh.addInstallation(101, "ngcodelabrepo", [
      { id: 9001, name: "aiem-sandbox" },
      { id: 9002, name: "second" },
    ]);
    gh.addInstallation(202, "someone-else", [{ id: 9100, name: "theirs" }]);
    app = await startTestApp({ githubApp: gh, githubWebhookSecret: secret });
    owner = await app.token("auth0|owner", { email: "owner@example.com" });
    mfa = await app.token("auth0|owner", { email: "owner@example.com", amr: ["mfa"] });
    adminMfa = await app.token("auth0|admin", { email: "admin@example.com", amr: ["mfa"] });
    viewer = await app.token("auth0|viewer", { email: "viewer@example.com" });
    for (const t of [owner, adminMfa, viewer]) await app.call("GET", "/me", { token: t });
    orgId = (await app.call("POST", "/orgs", { token: owner, body: { name: "A", slug: "org-a" } }))
      .body.id;
    for (const [email, role] of [
      ["admin@example.com", "admin"],
      ["viewer@example.com", "viewer"],
    ]) {
      await app.call("PUT", `/orgs/${orgId}/members`, { token: owner, body: { email, role } });
    }
    projectId = (
      await app.call("POST", `/orgs/${orgId}/projects`, { token: owner, body: { name: "P1" } })
    ).body.id;
    project2 = (
      await app.call("POST", `/orgs/${orgId}/projects`, { token: owner, body: { name: "P2" } })
    ).body.id;
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  it("shows the App as configured and needs MFA to start an install", async () => {
    const o = await app.call("GET", `/orgs/${orgId}/github`, { token: viewer });
    expect(o.body).toMatchObject({ configured: true, appSlug: "aiem-test", installations: [] });
    const noMfa = await app.call("POST", `/orgs/${orgId}/github/install`, { token: owner });
    expect(noMfa.body.code).toBe("mfa_required");
    expect(
      (await app.call("POST", `/orgs/${orgId}/github/install`, { token: viewer })).status,
    ).toBe(403);
    const ok = await app.call("POST", `/orgs/${orgId}/github/install`, { token: mfa });
    expect(ok.body.url).toMatch(
      /^https:\/\/github\.com\/apps\/aiem-test\/installations\/new\?state=/,
    );
  });

  it("binds an installation to the org and person who started it", async () => {
    const state = await installState();
    const forged = await app.call("POST", `/orgs/${orgId}/github/installations`, {
      token: mfa,
      body: { installationId: 101, state: "garbage" },
    });
    expect(forged.status).toBe(400);
    const otherPerson = await app.call("POST", `/orgs/${orgId}/github/installations`, {
      token: adminMfa,
      body: { installationId: 101, state },
    });
    expect(otherPerson.status).toBe(403);
    const ok = await app.call("POST", `/orgs/${orgId}/github/installations`, {
      token: mfa,
      body: { installationId: 101, state },
    });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ accountLogin: "ngcodelabrepo", githubInstallationId: 101 });
    installationId = ok.body.id;
    // Repeating the setup redirect is harmless.
    const again = await app.call("POST", `/orgs/${orgId}/github/installations`, {
      token: mfa,
      body: { installationId: 101, state: await installState() },
    });
    expect(again.body.id).toBe(installationId);
  });

  it("links one repository per project, only from the installation", async () => {
    const repos = await app.call(
      "GET",
      `/orgs/${orgId}/github/installations/${installationId}/repositories`,
      {
        token: adminMfa,
      },
    );
    expect(repos.body.map((r: { fullName: string }) => r.fullName)).toEqual([
      "ngcodelabrepo/aiem-sandbox",
      "ngcodelabrepo/second",
    ]);
    const foreign = await app.call("PUT", `/orgs/${orgId}/projects/${projectId}/repository`, {
      token: mfa,
      body: { installationId, repositoryId: 9100 },
    });
    expect(foreign.status).toBe(422);
    const ok = await app.call("PUT", `/orgs/${orgId}/projects/${projectId}/repository`, {
      token: mfa,
      body: { installationId, repositoryId: 9001 },
    });
    expect(ok.body).toMatchObject({
      fullName: "ngcodelabrepo/aiem-sandbox",
      defaultBranch: "main",
    });
    const taken = await app.call("PUT", `/orgs/${orgId}/projects/${project2}/repository`, {
      token: mfa,
      body: { installationId, repositoryId: 9001 },
    });
    expect(taken.status).toBe(409);
    await app.call("PUT", `/orgs/${orgId}/projects/${project2}/repository`, {
      token: mfa,
      body: { installationId, repositoryId: 9002 },
    });
    expect(
      (await app.call("GET", `/orgs/${orgId}/projects/${projectId}/repository`, { token: viewer }))
        .status,
    ).toBe(200);
    expect(
      (
        await app.call("POST", `/orgs/${orgId}/projects/${projectId}/repository/git-credentials`, {
          token: viewer,
        })
      ).status,
    ).toBe(403);
  });

  it("verifies webhook signatures and stores each delivery once", async () => {
    const bad = await deliver("push", { installation: { id: 101 } }, "d-bad", "sha256=deadbeef");
    expect(bad.status).toBe(401);
    const first = await deliver(
      "push",
      { installation: { id: 101 }, ref: "refs/heads/ai/x" },
      "d-1",
    );
    expect(first.status).toBe(202);
    expect(await first.json()).toEqual({ duplicate: false });
    const again = await deliver(
      "push",
      { installation: { id: 101 }, ref: "refs/heads/ai/x" },
      "d-1",
    );
    expect(await again.json()).toEqual({ duplicate: true });
  });

  it("unlinks repositories the installation loses, and everything on uninstall", async () => {
    await deliver("installation_repositories", {
      action: "removed",
      installation: { id: 101 },
      repositories_removed: [{ id: 9002 }],
    });
    expect(
      (await app.call("GET", `/orgs/${orgId}/projects/${project2}/repository`, { token: owner }))
        .status,
    ).toBe(404);
    expect(
      (await app.call("GET", `/orgs/${orgId}/projects/${projectId}/repository`, { token: owner }))
        .status,
    ).toBe(200);
    await deliver("installation", { action: "deleted", installation: { id: 101 } });
    expect(
      (await app.call("GET", `/orgs/${orgId}/projects/${projectId}/repository`, { token: owner }))
        .status,
    ).toBe(404);
    expect(
      (await app.call("GET", `/orgs/${orgId}/github`, { token: owner })).body.installations,
    ).toEqual([]);
    const audit = await app.call("GET", `/orgs/${orgId}/audit`, { token: owner });
    const actions = (audit.body.items ?? audit.body).map((e: { action: string }) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "github.installed",
        "github.repository_linked",
        "github.repository_access_removed",
        "github.uninstalled",
      ]),
    );
  });
});

describe("GitHub not configured", () => {
  it("explains instead of failing obscurely, and refuses webhooks", async () => {
    const app = await startTestApp();
    try {
      const mfa = await app.token("auth0|o", { email: "o@example.com", amr: ["mfa"] });
      await app.call("GET", "/me", { token: mfa });
      const orgId = (
        await app.call("POST", "/orgs", { token: mfa, body: { name: "A", slug: "a-1" } })
      ).body.id;
      expect((await app.call("GET", `/orgs/${orgId}/github`, { token: mfa })).body.configured).toBe(
        false,
      );
      const res = await app.call("POST", `/orgs/${orgId}/github/install`, { token: mfa });
      expect(res.status).toBe(503);
      expect(res.body.message).toMatch(/GITHUB_APP_ID/);
      const hook = await fetch(`${app.base}/github/webhooks`, { method: "POST", body: "{}" });
      expect(hook.status).toBe(503);
    } finally {
      await app.close();
    }
  }, 60_000);
});
