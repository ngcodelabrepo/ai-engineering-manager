import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ticketRuns } from "../execution/execution.schema.js";
import { ReviewService } from "../review/review.service.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository, projectWithPlan } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";
import { FLUTTER_CHECKS, FLUTTER_WORKFLOW_PATH } from "./flutter-ci-workflow.js";

const OWN_CI = "name: Their CI\non: push\njobs: {}\n";

/** MD-3: proposing the Flutter CI workflow, leaving repositories' own CI alone, and the gates. */
describe("Flutter CI workflow proposals", () => {
  const gh = new FakeGitHub();
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let t: Awaited<ReturnType<typeof projectWithPlan>>;
  let installationId: string;
  const base = (p: string) => `/orgs/${t.orgId}/projects/${p}/repository/ci-workflow`;

  async function project(name: string, repositoryId: number) {
    const p = (
      await app.call("POST", `/orgs/${t.orgId}/projects`, { token: t.owner, body: { name } })
    ).body.id as string;
    const linked = await app.call("PUT", `/orgs/${t.orgId}/projects/${p}/repository`, {
      token: t.mfa,
      body: { installationId, repositoryId },
    });
    expect(linked.status).toBe(200);
    return p;
  }

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [
      {
        id: 9001,
        name: "app",
        files: { "pubspec.yaml": "name: app\nenvironment:\n  sdk: ^3.14.3\n  flutter: 3.50.4\n" },
      },
      {
        id: 9002,
        name: "has-ci",
        files: { "pubspec.yaml": "name: app\n", ".github/workflows/ci.yml": OWN_CI },
      },
      { id: 9003, name: "web", files: { "package.json": "{}" } },
      { id: 9004, name: "refused", files: { "pubspec.yaml": "name: app\n" } },
    ]);
    await gh.start();
    app = await startTestApp({ githubApp: gh });
    t = await projectWithPlan(app);
    await linkRepository(app, t, 101, 9001);
    installationId = (await app.call("GET", `/orgs/${t.orgId}/github`, { token: t.owner })).body
      .installations[0].id;
  });
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  it("proposes the workflow as a pull request, only for admins with MFA", async () => {
    const before = await app.call("GET", base(t.projectId), { token: t.owner });
    expect(before.body).toMatchObject({
      eligible: true,
      installed: false,
      otherWorkflows: [],
      proposal: null,
      checks: [FLUTTER_CHECKS.test, FLUTTER_CHECKS.android, FLUTTER_CHECKS.ios],
    });
    expect((await app.call("POST", base(t.projectId), { token: t.owner })).body.code).toBe(
      "mfa_required",
    );

    const res = await app.call("POST", base(t.projectId), { token: t.mfa, body: {} });
    expect(res.status).toBe(201);
    expect(res.body.branch).toMatch(/^ai\/ci\/flutter-workflow-/);
    // The file is on the ai/ branch only; main is untouched until a person merges.
    const pr = gh.pulls.find((p) => p.number === res.body.number)!;
    expect(pr).toMatchObject({ head: res.body.branch, base: "main", fullName: "acme/app" });
    expect(pr.body).toContain("Nothing merges this but you");
    const file = await gh.readFile(
      { installationId: 101, repositoryId: 9001, fullName: "acme/app" },
      res.body.branch,
      FLUTTER_WORKFLOW_PATH,
    );
    expect(file).toContain(`name: ${FLUTTER_CHECKS.android}`);
    // The Flutter the repository's pubspec.yaml pins, not the sandbox's.
    expect(file).toContain('flutter-version: "3.50.4"');
    expect(pr.body).toContain("Flutter: 3.50.4, as your pubspec.yaml asks.");
    expect(
      await gh.readFile(
        { installationId: 101, repositoryId: 9001, fullName: "acme/app" },
        "main",
        FLUTTER_WORKFLOW_PATH,
      ),
    ).toBeNull();
    // Writing under .github/workflows needs GitHub's workflows permission.
    expect(gh.tokenRequests).toContainEqual({
      installationId: 101,
      repositoryId: 9001,
      permissions: { contents: "write", metadata: "read", workflows: "write" },
    });

    const after = await app.call("GET", base(t.projectId), { token: t.owner });
    expect(after.body.proposal).toMatchObject({ number: res.body.number, state: "open" });
    const again = await app.call("POST", base(t.projectId), { token: t.mfa, body: {} });
    expect(again.body).toMatchObject({ code: "already_proposed", url: pr.url });

    const audit = await app.call("GET", `/orgs/${t.orgId}/audit?limit=50`, { token: t.owner });
    const entries = (audit.body.items ?? audit.body) as { action: string; payload: unknown }[];
    expect(entries.find((e) => e.action === "github.ci_workflow_proposed")?.payload).toMatchObject({
      number: res.body.number,
      ios: true,
      alongside: [],
    });

    // Once merged it is installed, and is not proposed again.
    gh.commit("acme/app", "main", { [FLUTTER_WORKFLOW_PATH]: file! });
    pr.closed = true;
    pr.merged = true;
    const installed = await app.call("GET", base(t.projectId), { token: t.owner });
    expect(installed.body).toMatchObject({ installed: true });
    expect((await app.call("POST", base(t.projectId), { token: t.mfa })).body.code).toBe(
      "already_installed",
    );
  });

  it("leaves a repository's own workflow alone unless an admin asks", async () => {
    const p = await project("Has CI", 9002);
    const status = await app.call("GET", base(p), { token: t.owner });
    expect(status.body).toMatchObject({ eligible: true, otherWorkflows: ["ci.yml"] });
    const refused = await app.call("POST", base(p), { token: t.mfa, body: {} });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "has_own_workflow", workflows: ["ci.yml"] });
    expect(gh.pulls.filter((x) => x.fullName === "acme/has-ci")).toHaveLength(0);

    const asked = await app.call("POST", base(p), {
      token: t.mfa,
      body: { alongsideExisting: true, ios: false },
    });
    expect(asked.status).toBe(201);
    expect(asked.body.checks).toEqual([FLUTTER_CHECKS.test, FLUTTER_CHECKS.android]);
    const ref = { installationId: 101, repositoryId: 9002, fullName: "acme/has-ci" };
    // Their file is unchanged on the proposal branch; only the platform's is added.
    expect(await gh.readFile(ref, asked.body.branch, ".github/workflows/ci.yml")).toBe(OWN_CI);
    expect(await gh.listDirectory(ref, asked.body.branch, ".github/workflows")).toEqual([
      "aiem-flutter.yml",
      "ci.yml",
    ]);
    expect(gh.pulls.at(-1)!.body).toContain("Your existing workflows (`ci.yml`) are not changed");
  });

  it("explains a refused pull request and removes the branch it made", async () => {
    const p = await project("Refused", 9004);
    gh.failPullRequests = "Resource not accessible by integration";
    const res = await app.call("POST", base(p), { token: t.mfa, body: {} });
    gh.failPullRequests = null;
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("pull_request_failed");
    expect(res.body.message).toContain("Resource not accessible by integration");
    const ref = { installationId: 101, repositoryId: 9004, fullName: "acme/refused" };
    expect(await gh.listDirectory(ref, "main", ".github/workflows")).toEqual([]);
    expect(gh.branches("acme/refused")).toEqual(["main"]);
    // A retry works once GitHub accepts.
    expect((await app.call("POST", base(p), { token: t.mfa, body: {} })).status).toBe(201);
  });

  it("is only for Flutter repositories", async () => {
    const p = await project("Web", 9003);
    expect((await app.call("GET", base(p), { token: t.owner })).body.eligible).toBe(false);
    const res = await app.call("POST", base(p), { token: t.mfa, body: {} });
    expect(res.body.code).toBe("not_flutter");
  });

  it("makes the gates wait for the workflow's checks, and links its artifacts", async () => {
    // A run on a commit that has the workflow (the first test merged it to main).
    const head = gh.commit("acme/app", "ai/t-1", { "lib/x.dart": "void x() {}\n" });
    const [run] = await app.db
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
        prNumber: 1,
        headSha: head,
      })
      .returning();
    gh.checks.set(head, [
      {
        name: FLUTTER_CHECKS.test,
        status: "completed",
        conclusion: "success",
        detailsUrl: null,
        app: "github-actions",
      },
    ]);
    const review = app.get<ReviewService>(ReviewService);
    await review.refreshGates(run!);
    const readiness = await app.call(
      "GET",
      `/orgs/${t.orgId}/ticket-runs/${run!.id}/merge-readiness`,
      { token: t.owner },
    );
    const ci = (readiness.body.gates as { key: string; status: string }[]).filter((g) =>
      g.key.startsWith("ci:"),
    );
    expect(ci).toEqual([
      expect.objectContaining({ key: `ci:${FLUTTER_CHECKS.test}`, status: "passed" }),
      expect.objectContaining({ key: `ci:${FLUTTER_CHECKS.android}`, status: "pending" }),
      expect.objectContaining({ key: `ci:${FLUTTER_CHECKS.ios}`, status: "pending" }),
    ]);

    gh.artifacts.set(head, [
      {
        name: `android-debug-${head}`,
        sizeBytes: 70_000_000,
        expired: false,
        expiresAt: "2027-01-06T00:00:00Z",
        digest: "sha256:0123abcd",
        runUrl: "https://github.com/acme/app/actions/runs/1",
        workflowName: "Flutter CI (AI Engineering Manager)",
      },
    ]);
    const url = `/orgs/${t.orgId}/ticket-runs/${run!.id}/ci-artifacts`;
    const listed = await app.call("GET", url, { token: t.owner });
    expect(listed.body).toMatchObject({
      available: true,
      artifacts: [
        { name: `android-debug-${head}`, runUrl: "https://github.com/acme/app/actions/runs/1" },
      ],
    });
    gh.actionsForbidden = true;
    const forbidden = await app.call("GET", url, { token: t.owner });
    expect(forbidden.body).toMatchObject({ available: false, artifacts: [] });
    expect(forbidden.body.reason).toContain("Actions: Read-only");
    gh.actionsForbidden = false;
  });
});
