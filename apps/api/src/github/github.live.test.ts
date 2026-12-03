import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { GIT_ENV } from "../test/fake-github.js";
import { startTestApp } from "../test/test-app.js";
import { GitHubAppClient } from "./app-client.js";

/**
 * Against REAL GitHub: `pnpm --filter @aiem/api test:github-live` with the App configured and
 * GITHUB_TEST_REPO set (docs/github-app.md). Pushes one ai/ branch to the test repository,
 * checks that main is refused, then deletes the branch. Never runs in CI.
 */
const env = process.env;
const enabled = Boolean(
  env.AIEM_GITHUB_LIVE === "1" &&
  env.GITHUB_APP_ID &&
  env.GITHUB_APP_SLUG &&
  (env.GITHUB_APP_PRIVATE_KEY_PATH || env.GITHUB_APP_PRIVATE_KEY) &&
  env.GITHUB_TEST_REPO,
);
const run = promisify(execFile);

describe.skipIf(!enabled)("live: git proxy against the real test repository", () => {
  it("pushes an ai/ branch and is refused main", { timeout: 180_000 }, async () => {
    const gh = new GitHubAppClient({
      appId: env.GITHUB_APP_ID!,
      slug: env.GITHUB_APP_SLUG!,
      privateKeyPem:
        env.GITHUB_APP_PRIVATE_KEY ?? readFileSync(env.GITHUB_APP_PRIVATE_KEY_PATH!, "utf8"),
    });
    let found: { installationId: number; repoId: number } | undefined;
    for (const i of await gh.listInstallations()) {
      const repo = (await gh.listInstallationRepositories(i.id)).find(
        (r) => r.fullName === env.GITHUB_TEST_REPO,
      );
      if (repo) found = { installationId: i.id, repoId: repo.id };
    }
    expect(found, `the App is not installed on ${env.GITHUB_TEST_REPO}`).toBeDefined();

    const app = await startTestApp({ githubApp: gh });
    const work = mkdtempSync(join(tmpdir(), "aiem-live-"));
    const branch = `ai/live-check-${Date.now().toString(36)}`;
    try {
      const mfa = await app.token("auth0|owner", { email: "owner@example.com", amr: ["mfa"] });
      await app.call("GET", "/me", { token: mfa });
      const orgId = (
        await app.call("POST", "/orgs", { token: mfa, body: { name: "Live", slug: "live" } })
      ).body.id;
      const projectId = (
        await app.call("POST", `/orgs/${orgId}/projects`, { token: mfa, body: { name: "Live" } })
      ).body.id;
      const { url } = (await app.call("POST", `/orgs/${orgId}/github/install`, { token: mfa }))
        .body;
      const inst = await app.call("POST", `/orgs/${orgId}/github/installations`, {
        token: mfa,
        body: {
          installationId: found!.installationId,
          state: new URL(url).searchParams.get("state"),
        },
      });
      await app.call("PUT", `/orgs/${orgId}/projects/${projectId}/repository`, {
        token: mfa,
        body: { installationId: inst.body.id, repositoryId: found!.repoId },
      });
      const creds = (
        await app.call("POST", `/orgs/${orgId}/projects/${projectId}/repository/git-credentials`, {
          token: mfa,
        })
      ).body;
      const header = Buffer.from(`x-access-token:${creds.token}`).toString("base64");
      const git = (args: string[]) =>
        run("git", ["-c", `http.extraHeader=Authorization: Basic ${header}`, ...args], {
          cwd: work,
          env: GIT_ENV,
        });

      await git(["clone", "-q", creds.remoteUrl, "."]);
      writeFileSync(join(work, "LIVE_CHECK.md"), `checked ${new Date().toISOString()}\n`);
      await git(["add", "LIVE_CHECK.md"]);
      await git(["commit", "-q", "-m", "Live check (safe to delete)"]);
      await git(["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
      const refused = await git(["push", "origin", "HEAD:main"]).then(
        () => "pushed",
        (e: { stderr?: string }) => e.stderr ?? "failed",
      );
      expect(refused).toContain("agents may only push branches under ai/");
    } finally {
      await gh
        .deleteBranch(found!.installationId, found!.repoId, env.GITHUB_TEST_REPO!, branch)
        .catch(() => undefined);
      await app.close();
      rmSync(work, { recursive: true, force: true });
    }
  });
});
