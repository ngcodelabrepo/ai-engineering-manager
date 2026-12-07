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
      {
        id: 9003,
        name: "flutter-app",
        files: { "pubspec.yaml": "name: app\n", "package.json": "{}" },
      },
      { id: 9004, name: "unknown", files: { "README.md": "hi" } },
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
      "ngcodelabrepo/flutter-app",
      "ngcodelabrepo/unknown",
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

  it("detects the language when linking, and lets an admin override it (MC-1)", async () => {
    const p = (
      await app.call("POST", `/orgs/${orgId}/projects`, { token: owner, body: { name: "Lang" } })
    ).body.id;
    const linked = await app.call("PUT", `/orgs/${orgId}/projects/${p}/repository`, {
      token: mfa,
      body: { installationId, repositoryId: 9003 },
    });
    // pubspec.yaml wins over a tooling package.json.
    expect(linked.body).toMatchObject({ language: "dart", languageSource: "detected" });
    const shown = await app.call("GET", `/orgs/${orgId}/projects/${p}/repository`, {
      token: viewer,
    });
    expect(shown.body.profile).toMatchObject({
      language: "dart",
      label: "Dart / Flutter",
      image: "aiem/sandbox-dart:1",
      allowHosts: ["pub.dev", "storage.googleapis.com"],
    });
    // Detection reads root files with a read-only token for that repository.
    expect(gh.tokenRequests).toContainEqual({
      installationId: 101,
      repositoryId: 9003,
      permissions: { contents: "read", metadata: "read" },
    });

    const url = `/orgs/${orgId}/projects/${p}/repository/language`;
    expect((await app.call("PUT", url, { token: viewer, body: { language: "go" } })).status).toBe(
      403,
    );
    expect((await app.call("PUT", url, { token: owner, body: { language: "go" } })).body.code).toBe(
      "mfa_required",
    );
    expect(
      (await app.call("PUT", url, { token: adminMfa, body: { language: "cobol" } })).status,
    ).toBe(422);
    const set = await app.call("PUT", url, { token: adminMfa, body: { language: "python" } });
    expect(set.body).toMatchObject({ language: "python", languageSource: "manual" });
    const again = await app.call("GET", `/orgs/${orgId}/projects/${p}/repository`, {
      token: viewer,
    });
    expect(again.body.profile.allowHosts).toEqual(["pypi.org", "files.pythonhosted.org"]);
    const back = await app.call("PUT", url, { token: adminMfa, body: { language: null } });
    expect(back.body).toMatchObject({ language: "dart", languageSource: "detected" });
    const audit = await app.call("GET", `/orgs/${orgId}/audit?limit=50`, { token: owner });
    const entries = (audit.body.items ?? audit.body) as { action: string; payload: unknown }[];
    expect(
      entries.filter((e) => e.action === "github.repository_language_set").map((e) => e.payload),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: "dart", to: "python" }),
        expect.objectContaining({ from: "python", to: "dart", detected: true }),
      ]),
    );

    // Nothing recognisable: unknown, and runs fall back to TypeScript.
    const p2 = (
      await app.call("POST", `/orgs/${orgId}/projects`, { token: owner, body: { name: "Unk" } })
    ).body.id;
    const unk = await app.call("PUT", `/orgs/${orgId}/projects/${p2}/repository`, {
      token: mfa,
      body: { installationId, repositoryId: 9004 },
    });
    expect(unk.body).toMatchObject({ language: null, languageSource: null });
    expect(
      (await app.call("GET", `/orgs/${orgId}/projects/${p2}/repository`, { token: viewer })).body
        .profile.language,
    ).toBe("typescript");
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
