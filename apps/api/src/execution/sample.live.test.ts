import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { architectureVersions } from "../architecture/architecture.schema.js";
import { users } from "../db/schema.js";
import { AnthropicProvider } from "../gateway/anthropic.provider.js";
import { limitsFromEnv } from "../gateway/budget.js";
import { GitHubAppClient } from "../github/app-client.js";
import { epics, milestones, plans, tickets } from "../planning/planning.schema.js";
import { SandboxRunner } from "../sandbox/runner.js";
import { startTestApp } from "../test/test-app.js";
import { executionConfigFromEnv } from "./config.js";
import { TICKET_RUNNER, type InProcessTicketRunner } from "./runner.js";

/**
 * MA-10 acceptance: "on the sample repo, 3 of 5 seeded tickets produce passing PRs".
 *
 * Spends REAL API credits (at most the per-run cap per ticket; US$5 in total with the default
 * US$1 cap). Runs only through `pnpm --filter @aiem/api eval:sample` with model calls on, the
 * GitHub App configured, the sandbox images built, and examples/sample-repo pushed to the test
 * repository's default branch (docs/workspace-runs.md). Never runs in CI.
 */
const env = process.env;
const enabled = Boolean(
  env.AIEM_SAMPLE_EVAL === "1" &&
  env.AIEM_MODEL_CALLS === "on" &&
  env.GITHUB_APP_ID &&
  env.GITHUB_APP_SLUG &&
  (env.GITHUB_APP_PRIVATE_KEY_PATH || env.GITHUB_APP_PRIVATE_KEY) &&
  env.GITHUB_TEST_REPO,
);

export const SAMPLE_TICKETS = [
  {
    title: "Remove items by id",
    description:
      "Add `remove(id)` to TodoList. It deletes the item and returns true, or returns false when no item has that id.",
    acceptanceCriteria: [
      "remove(id) deletes the item with that id and returns true",
      "remove(id) returns false and changes nothing when the id does not exist",
      "Tests cover both cases",
    ],
  },
  {
    title: "Toggle items done and open",
    description:
      "Add `toggle(id)` to TodoList. It flips the item's `done` flag and returns the updated item; it throws a RangeError for an unknown id.",
    acceptanceCriteria: [
      "toggle(id) flips done from false to true and back",
      "toggle(id) returns the updated item",
      "toggle(id) throws RangeError for an unknown id",
      "Tests cover these cases",
    ],
  },
  {
    title: "Filter items by status",
    description:
      'Add `filter(status)` to TodoList where status is "all", "done" or "open". Any other value throws a TypeError.',
    acceptanceCriteria: [
      'filter("all") returns every item, oldest first',
      'filter("done") and filter("open") return only matching items',
      "Any other status throws TypeError",
      "Tests cover each status and the error",
    ],
  },
  {
    title: "Validate titles when adding",
    description:
      "`add(title)` must reject titles that are not strings or are empty after trimming, with a TypeError. Valid titles are stored trimmed.",
    acceptanceCriteria: [
      "add throws TypeError for non-strings, empty and whitespace-only titles",
      "add stores the trimmed title",
      "Existing behaviour and tests keep working",
    ],
  },
  {
    title: "Summary statistics",
    description: "Add `stats()` to TodoList returning `{ total, done, open }` counts.",
    acceptanceCriteria: [
      "stats() on an empty list returns { total: 0, done: 0, open: 0 }",
      "stats() counts done and open items correctly",
      "Tests cover both cases",
    ],
  },
];

describe.skipIf(!enabled)("MA-10 acceptance on the sample repository (REAL credits)", () => {
  it(
    "3 of 5 seeded tickets produce passing pull requests",
    { timeout: 5 * 60 * 60_000 },
    async () => {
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

      const config = executionConfigFromEnv(0);
      const app = await startTestApp(
        {
          githubApp: gh,
          modelProvider: new AnthropicProvider(env.ANTHROPIC_API_KEY!),
          budgetLimits: limitsFromEnv(),
          sandbox: new SandboxRunner(),
          execution: config,
        },
        { listenHost: "0.0.0.0" },
      );
      config.sandboxApiUrl = app.base.replace("127.0.0.1", "host.docker.internal");
      const results: {
        key: string;
        status: string;
        pr: string | null;
        usd: number;
        error: string | null;
      }[] = [];
      try {
        const mfa = await app.token("auth0|owner", { email: "owner@example.com", amr: ["mfa"] });
        await app.call("GET", "/me", { token: mfa });
        const orgId = (
          await app.call("POST", "/orgs", { token: mfa, body: { name: "Eval", slug: "eval" } })
        ).body.id;
        const projectId = (
          await app.call("POST", `/orgs/${orgId}/projects`, {
            token: mfa,
            body: { name: "Sample" },
          })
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

        // A locked architecture and a ready plan, seeded directly (no planning credits spent).
        const [user] = await app.db.select().from(users).limit(1);
        const [version] = await app.db
          .insert(architectureVersions)
          .values({
            orgId,
            projectId,
            number: 1,
            status: "approved",
            summary: "Plain Node.js library, node:test.",
            lockedAt: new Date(),
            approvedBy: user!.id,
          })
          .returning();
        const [plan] = await app.db
          .insert(plans)
          .values({
            orgId,
            projectId,
            architectureVersionId: version!.id,
            number: 1,
            status: "ready",
            summary: "Sample tickets",
          })
          .returning();
        const [m] = await app.db
          .insert(milestones)
          .values({ planId: plan!.id, key: "M1", position: 1, title: "Sample", goal: "Evaluate" })
          .returning();
        const [e] = await app.db
          .insert(epics)
          .values({
            planId: plan!.id,
            milestoneId: m!.id,
            key: "E1",
            position: 1,
            title: "To-do features",
            description: "",
          })
          .returning();
        const seeded = await app.db
          .insert(tickets)
          .values(
            SAMPLE_TICKETS.map((t, i) => ({
              planId: plan!.id,
              architectureVersionId: version!.id,
              epicId: e!.id,
              key: `T-${i + 1}`,
              position: i + 1,
              title: t.title,
              description: t.description,
              businessContext: "Sample evaluation ticket.",
              technicalContext: "CommonJS, no dependencies; tests use node:test in test/.",
              acceptanceCriteria: t.acceptanceCriteria,
              priority: "medium" as const,
              complexity: "low" as const,
              assignedRole: "backend_developer",
              requiredSkills: ["JavaScript"],
              deliverables: ["Code", "Tests"],
              testingRequirements: ["npm test passes"],
              reviewRequirements: ["Code review"],
              service: "lib",
              userStoryIds: [],
              status: "ready" as const,
            })),
          )
          .returning();

        for (const ticket of seeded) {
          const res = await app.call("POST", `/orgs/${orgId}/tickets/${ticket.id}/runs`, {
            token: mfa,
            body: { confirm: true },
          });
          if (res.status !== 202) {
            results.push({
              key: ticket.key,
              status: `not started: ${res.body.code}`,
              pr: null,
              usd: 0,
              error: res.body.message,
            });
            continue;
          }
          await app.get<InProcessTicketRunner>(TICKET_RUNNER).last;
          const run = (
            await app.call("GET", `/orgs/${orgId}/ticket-runs/${res.body.id}`, { token: mfa })
          ).body;
          results.push({
            key: ticket.key,
            status: run.status,
            pr: run.prUrl,
            usd: run.costUsd,
            error: run.error,
          });
          console.log(
            `${ticket.key} ${run.status} ${run.prUrl ?? ""} US$${run.costUsd.toFixed(4)} ${run.error ?? ""}`,
          );
        }
      } finally {
        await app.close();
        console.table(results);
        console.log(`total US$${results.reduce((s, r) => s + r.usd, 0).toFixed(4)}`);
      }
      expect(results.filter((r) => r.status === "pr_opened").length).toBeGreaterThanOrEqual(3);
    },
  );
});
