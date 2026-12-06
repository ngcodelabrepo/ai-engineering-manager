import { eq } from "drizzle-orm";
import { AllocationService } from "../allocation/allocation.service.js";
import { WORKFLOW_RUNNER, type InProcessRunner } from "../architecture/runner.js";
import { ticketRuns } from "../execution/execution.schema.js";
import { tickets } from "../planning/planning.schema.js";
import { PLANNING_RUNNER, type InProcessPlanningRunner } from "../planning/runner.js";
import type { FakeGitHub } from "./fake-github.js";
import type { startTestApp } from "./test-app.js";

type App = Awaited<ReturnType<typeof startTestApp>>;

/**
 * Org -> project -> requirement -> architecture (fake model) -> every decision approved ->
 * locked -> plan. Returns the plan's tickets (T-1 ready; T-2, T-3 waiting on it).
 */
export async function projectWithPlan(app: App, opts: { sub?: string; slug?: string } = {}) {
  const sub = opts.sub ?? "auth0|owner";
  const email = `${sub.replace(/\W/g, "")}@example.com`;
  const owner = await app.token(sub, { email });
  const mfa = await app.token(sub, { email, amr: ["mfa"] });
  await app.call("GET", "/me", { token: owner });
  const orgId: string = (
    await app.call("POST", "/orgs", {
      token: owner,
      body: { name: "Org", slug: opts.slug ?? "org-a" },
    })
  ).body.id;
  const projectId: string = (
    await app.call("POST", `/orgs/${orgId}/projects`, { token: owner, body: { name: "Food" } })
  ).body.id;
  const base = `/orgs/${orgId}/projects/${projectId}`;
  await app.call("POST", `${base}/requirements`, {
    token: owner,
    body: { kind: "functional", body: "Customers order food" },
  });
  const arch = await app.call("POST", `${base}/architecture`, {
    token: owner,
    body: { confirm: true },
  });
  await app.get<InProcessRunner>(WORKFLOW_RUNNER).last;
  const v = `/orgs/${orgId}/architecture-versions/${arch.body.id}`;
  for (const d of (await app.call("GET", v, { token: owner })).body.decisions as { id: string }[]) {
    await app.call("POST", `${v}/decisions/${d.id}/approve`, { token: mfa });
  }
  await app.call("POST", `${v}/approve`, { token: mfa });
  const plan = await app.call("POST", `${base}/plan`, { token: owner, body: { confirm: true } });
  await app.get<InProcessPlanningRunner>(PLANNING_RUNNER).last;
  const full = (await app.call("GET", `/orgs/${orgId}/plans/${plan.body.id}`, { token: owner }))
    .body as {
    tickets: { id: string; key: string; status: string }[];
  };
  const ticket = (key: string) => full.tickets.find((t) => t.key === key)!;
  return { owner, mfa, orgId, projectId, base, planId: plan.body.id as string, ticket };
}

/** Installs the (fake) GitHub App for the org and links a repository to the project. */
export async function linkRepository(
  app: App,
  t: { mfa: string; orgId: string; projectId: string },
  githubInstallationId: number,
  repositoryId: number,
) {
  const { url } = (await app.call("POST", `/orgs/${t.orgId}/github/install`, { token: t.mfa }))
    .body;
  const inst = await app.call("POST", `/orgs/${t.orgId}/github/installations`, {
    token: t.mfa,
    body: { installationId: githubInstallationId, state: new URL(url).searchParams.get("state") },
  });
  await app.call("PUT", `/orgs/${t.orgId}/projects/${t.projectId}/repository`, {
    token: t.mfa,
    body: { installationId: inst.body.id, repositoryId },
  });
}

/**
 * A ticket run whose agent opened a pull request (what MA-10 produces): commits `files` on
 * ai/<key>/change in the fake repository, opens the PR, records the implementation allocation.
 */
export async function openedRun(
  app: App,
  gh: FakeGitHub,
  t: Awaited<ReturnType<typeof projectWithPlan>>,
  repo: { fullName: string; installationId: number; repositoryId: number },
  key: string,
  files: Record<string, string>,
  complexity: "low" | "medium" | "high" = "low",
  opts: { branch?: string; attempt?: number } = {},
) {
  const ticket = t.ticket(key);
  await app.db
    .update(tickets)
    .set({ status: "review_pending", complexity })
    .where(eq(tickets.id, ticket.id));
  const branch = opts.branch ?? `ai/${key.toLowerCase()}/change`;
  const headSha = gh.commit(repo.fullName, branch, files, `${key}: change`);
  const pr = await gh.createPullRequest(repo.installationId, repo.repositoryId, repo.fullName, {
    title: key,
    head: branch,
    base: "main",
    body: "",
  });
  const alloc = await app
    .get<AllocationService>(AllocationService)
    .allocate(
      t.orgId,
      { responsibility: "feature_implementation", complexity },
      { type: "ticket", id: ticket.id },
    );
  const [run] = await app.db
    .insert(ticketRuns)
    .values({
      orgId: t.orgId,
      projectId: t.projectId,
      ticketId: ticket.id,
      attempt: opts.attempt ?? 1,
      status: "pr_opened",
      mode: "agent",
      model: [alloc.model, ...alloc.fallbacks].join(","),
      effort: alloc.effort,
      allocationId: alloc.id,
      branch,
      testCommand: "npm test",
      testExitCode: 0,
      headSha,
      prNumber: pr.number,
      prUrl: pr.url,
    })
    .returning();
  return { run: run!, implementerTier: alloc.tier, implementerModel: alloc.model, headSha, branch };
}
