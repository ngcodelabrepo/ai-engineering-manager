import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeGitHub, GIT_ENV } from "../test/fake-github.js";
import { startTestApp } from "../test/test-app.js";

const run = promisify(execFile);
const REPO = "ngcodelabrepo/aiem-sandbox";

/** Runs git (async: the API under test lives in this process) with a git-proxy token. */
async function gitWith(token: string | null, args: string[], cwd?: string) {
  const auth = token
    ? [
        "-c",
        `http.extraHeader=Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
      ]
    : [];
  try {
    const r = await run("git", [...auth, ...args], { cwd, env: GIT_ENV });
    return { ok: true, out: r.stdout + r.stderr };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string };
    return { ok: false, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

describe("git proxy: agents can push only to ai/* on the linked repository", () => {
  const gh = new FakeGitHub();
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let mfa: string;
  let orgId: string, projectId: string, otherProjectId: string;
  let push: { remoteUrl: string; token: string };
  let work: string;

  beforeAll(async () => {
    gh.addInstallation(101, "ngcodelabrepo", [
      { id: 9001, name: "aiem-sandbox" },
      { id: 9002, name: "other" },
    ]);
    await gh.start();
    app = await startTestApp({ githubApp: gh });
    const owner = await app.token("auth0|owner", { email: "owner@example.com" });
    mfa = await app.token("auth0|owner", { email: "owner@example.com", amr: ["mfa"] });
    await app.call("GET", "/me", { token: owner });
    orgId = (await app.call("POST", "/orgs", { token: owner, body: { name: "A", slug: "org-a" } }))
      .body.id;
    projectId = (
      await app.call("POST", `/orgs/${orgId}/projects`, { token: owner, body: { name: "Shop" } })
    ).body.id;
    otherProjectId = (
      await app.call("POST", `/orgs/${orgId}/projects`, { token: owner, body: { name: "B" } })
    ).body.id;

    const { url } = (await app.call("POST", `/orgs/${orgId}/github/install`, { token: mfa })).body;
    const state = new URL(url).searchParams.get("state");
    const inst = await app.call("POST", `/orgs/${orgId}/github/installations`, {
      token: mfa,
      body: { installationId: 101, state },
    });
    expect(inst.status).toBe(201);
    const linked = await app.call("PUT", `/orgs/${orgId}/projects/${projectId}/repository`, {
      token: mfa,
      body: { installationId: inst.body.id, repositoryId: 9001 },
    });
    expect(linked.status).toBe(200);
    push = (
      await app.call("POST", `/orgs/${orgId}/projects/${projectId}/repository/git-credentials`, {
        token: mfa,
        body: { mode: "push" },
      })
    ).body;
    work = mkdtempSync(join(tmpdir(), "aiem-agent-"));
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await gh.stop();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  const mainBefore = () => gh.ref(REPO, "refs/heads/main");

  it("clones through the proxy and pushes a branch under ai/", async () => {
    expect(push.remoteUrl).toMatch(new RegExp(`/api/v1/git/${projectId}$`));
    const clone = await gitWith(push.token, ["clone", "-q", push.remoteUrl, work]);
    expect(clone.ok, clone.out).toBe(true);
    writeFileSync(join(work, "hello.txt"), "hi\n");
    await gitWith(null, ["add", "hello.txt"], work);
    await gitWith(null, ["commit", "-q", "-m", "Add hello"], work);
    const res = await gitWith(
      push.token,
      ["push", "-q", "origin", "HEAD:refs/heads/ai/t-1-hello"],
      work,
    );
    expect(res.ok, res.out).toBe(true);
    const head = (
      await run("git", ["rev-parse", "HEAD"], { cwd: work, env: GIT_ENV })
    ).stdout.trim();
    expect(gh.ref(REPO, "refs/heads/ai/t-1-hello")).toBe(head);
  });

  it("refuses pushing to main, with a clear message, before GitHub sees it", async () => {
    const before = mainBefore();
    const receivesBefore = gh.gitRequests.filter(
      (r) => r.startsWith("POST") && r.endsWith("receive-pack"),
    ).length;
    const res = await gitWith(push.token, ["push", "origin", "HEAD:main"], work);
    expect(res.ok).toBe(false);
    expect(res.out).toContain("[remote rejected]");
    expect(res.out).toContain("agents may only push branches under ai/");
    expect(mainBefore()).toBe(before);
    const receivesAfter = gh.gitRequests.filter(
      (r) => r.startsWith("POST") && r.endsWith("receive-pack"),
    ).length;
    expect(receivesAfter).toBe(receivesBefore);
  });

  it("refuses tags, other branches, deletions and mixed pushes (atomically)", async () => {
    for (const refspec of [
      "HEAD:refs/tags/v1",
      "HEAD:refs/heads/feature/x",
      ":refs/heads/ai/t-1-hello",
    ]) {
      const res = await gitWith(push.token, ["push", "origin", refspec], work);
      expect(res.ok, refspec).toBe(false);
      expect(res.out).toContain("[remote rejected]");
    }
    expect(gh.ref(REPO, "refs/tags/v1")).toBeNull();
    expect(gh.ref(REPO, "refs/heads/feature/x")).toBeNull();
    expect(gh.ref(REPO, "refs/heads/ai/t-1-hello")).not.toBeNull();

    const mixed = await gitWith(
      push.token,
      ["push", "origin", "HEAD:refs/heads/ai/t-2", "HEAD:main"],
      work,
    );
    expect(mixed.ok).toBe(false);
    expect(gh.ref(REPO, "refs/heads/ai/t-2")).toBeNull();
  });

  it("enforces a narrower per-ticket prefix", async () => {
    const narrow = (
      await app.call("POST", `/orgs/${orgId}/projects/${projectId}/repository/git-credentials`, {
        token: mfa,
        body: { mode: "push", pushPrefix: "refs/heads/ai/t-7/" },
      })
    ).body;
    expect(
      (await gitWith(narrow.token, ["push", "-q", "origin", "HEAD:refs/heads/ai/t-7/a"], work)).ok,
    ).toBe(true);
    expect(
      (await gitWith(narrow.token, ["push", "-q", "origin", "HEAD:refs/heads/ai/t-8/a"], work)).ok,
    ).toBe(false);
    const wide = await app.call(
      "POST",
      `/orgs/${orgId}/projects/${projectId}/repository/git-credentials`,
      {
        token: mfa,
        body: { mode: "push", pushPrefix: "refs/heads/" },
      },
    );
    expect(wide.status).toBe(422);
  });

  it("read-only tokens can fetch but never push", async () => {
    const read = (
      await app.call("POST", `/orgs/${orgId}/projects/${projectId}/repository/git-credentials`, {
        token: mfa,
        body: { mode: "read" },
      })
    ).body;
    expect((await gitWith(read.token, ["fetch", "-q", read.remoteUrl], work)).ok).toBe(true);
    const res = await gitWith(read.token, ["push", read.remoteUrl, "HEAD:refs/heads/ai/t-9"], work);
    expect(res.ok).toBe(false);
    expect(gh.ref(REPO, "refs/heads/ai/t-9")).toBeNull();
  });

  it("rejects missing, forged and other-project tokens", async () => {
    const base = push.remoteUrl;
    expect((await gitWith(null, ["ls-remote", base])).ok).toBe(false);
    expect((await gitWith("not-a-token", ["ls-remote", base])).ok).toBe(false);
    const otherUrl = base.replace(projectId, otherProjectId);
    const res = await fetch(`${otherUrl}/info/refs?service=git-upload-pack`, {
      headers: {
        authorization: `Basic ${Buffer.from(`x-access-token:${push.token}`).toString("base64")}`,
      },
    });
    expect(res.status).toBe(403);
    const dumb = await fetch(`${base}/HEAD`, {
      headers: {
        authorization: `Basic ${Buffer.from(`x-access-token:${push.token}`).toString("base64")}`,
      },
    });
    expect(dumb.status).toBe(404);
  });

  it("asks GitHub only for tokens scoped to the one linked repository, never admin", () => {
    expect(gh.tokenRequests.length).toBeGreaterThan(0);
    for (const r of gh.tokenRequests) {
      expect(r).toMatchObject({ installationId: 101, repositoryId: 9001 });
      expect(Object.keys(r.permissions).sort()).toEqual(["contents", "metadata"]);
    }
  });

  it("audits forwarded and refused pushes", async () => {
    const audit = await app.call("GET", `/orgs/${orgId}/audit`, { token: mfa });
    const actions = (audit.body.items ?? audit.body).map((e: { action: string }) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining(["git.push_forwarded", "git.push_refused", "github.git_token_minted"]),
    );
  });
});
