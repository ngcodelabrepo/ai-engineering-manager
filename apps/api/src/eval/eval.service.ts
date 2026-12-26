import { languageSandboxProblem } from "../execution/languages.js";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type OnModuleInit,
} from "@nestjs/common";
import { and, asc, desc, eq, isNull, max, sql } from "drizzle-orm";
import { architectureVersions } from "../architecture/architecture.schema.js";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { SANDBOX_RUNNER } from "../execution/config.js";
import { fixCycles, ticketRuns, type TicketRunRow } from "../execution/execution.schema.js";
import { ExecutionService } from "../execution/execution.service.js";
import { TICKET_RUNNER, type TicketRunner } from "../execution/runner.js";
import { BUDGET_LIMITS, GatewayService } from "../gateway/gateway.service.js";
import type { BudgetLimits } from "../gateway/budget.js";
import { modelInvocations } from "../gateway/gateway.schema.js";
import { GitHubService } from "../github/github.service.js";
import { MergeService } from "../merge/merge.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { epics, milestones, plans, tickets } from "../planning/planning.schema.js";
import { ProjectsService } from "../projects/projects.service.js";
import { ReviewService } from "../review/review.service.js";
import type { SandboxRunner } from "../sandbox/runner.js";
import {
  evalCases,
  evalRuns,
  evalScores,
  suiteProjects,
  type EvalCaseRow,
  type EvalRunRow,
} from "./eval.schema.js";
import { EVAL_EXECUTOR, type EvalCaseExecutor } from "./executor.js";
import {
  buildShortfall,
  compare,
  integrationTestShortfall,
  reviewRates,
  scoreCase,
  scoreReviewCase,
  suiteScore,
} from "./scoring.js";
import { AllocationService } from "../allocation/allocation.service.js";
import { reviewComments, reviews } from "../review/review.schema.js";
import { SUITES, suiteById, type EvalSuite } from "./suites.js";

/**
 * Evaluation harness (MA-14). A person starts a suite by hand (never on a schedule, never in
 * CI): its tickets run one after another through the normal pipeline (sandboxed agent, tests,
 * independent review, fix loop) in a project dedicated to the suite. Each case is scored from
 * what the pipeline recorded, scores are stored per role and model, and a drop of more than 10%
 * against the previous score for the same suite, role, model and mode raises an alert.
 *
 * Spending: every case is an ordinary ticket run, so the gateway's caps still apply (per run,
 * per ticket and per month); with model calls off the runs are scripted and free.
 */
@Injectable()
export class EvalService implements OnModuleInit {
  private readonly log = new Logger("Eval");
  /** The evaluation running in this process (tests await it). */
  last: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ExecutionService) private readonly execution: ExecutionService,
    @Inject(TICKET_RUNNER) private readonly runner: TicketRunner,
    @Inject(ReviewService) private readonly review: ReviewService,
    @Inject(MergeService) private readonly merge: MergeService,
    @Inject(GitHubService) private readonly github: GitHubService,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(GatewayService) private readonly gateway: GatewayService,
    @Inject(SANDBOX_RUNNER) private readonly sandbox: SandboxRunner,
    @Inject(BUDGET_LIMITS) private readonly limits: BudgetLimits,
    @Inject(EVAL_EXECUTOR) private readonly injected: EvalCaseExecutor | null,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(AllocationService) private readonly allocation: AllocationService,
  ) {}

  async onModuleInit() {
    // Evaluation pull requests never ask an approver to merge them.
    this.merge.exclude(async (run) => this.isEvalProject(run.projectId));
    // An evaluation runs in this process: one left running by a previous process is over.
    await this.db
      .update(evalRuns)
      .set({
        status: "interrupted",
        error: "The API restarted during the evaluation.",
        completedAt: new Date(),
      })
      .where(eq(evalRuns.status, "running"));
  }

  private async isEvalProject(projectId: string) {
    const [row] = await this.db
      .select({ id: suiteProjects.projectId })
      .from(suiteProjects)
      .where(eq(suiteProjects.projectId, projectId));
    return Boolean(row);
  }

  private suite(id: string): EvalSuite {
    const suite = suiteById(id);
    if (!suite)
      throw new NotFoundException({ code: "unknown_suite", message: `No suite "${id}".` });
    return suite;
  }

  /** What one evaluation may spend at most (each case is capped per ticket; the month too). */
  private estimate(suite: EvalSuite) {
    const live = this.gateway.live;
    return {
      live,
      mode: live ? "agent" : "scripted",
      cases: suite.cases.length,
      // A review case is one review (per-run cap); an implementation case is a whole ticket.
      maxUsd: live
        ? Math.min(
            suite.cases.length *
              (suite.kind === "review" ? this.limits.perRunUsd : this.limits.perTicketUsd),
            this.limits.monthlyUsd,
          )
        : 0,
      perTicketCapUsd: this.limits.perTicketUsd,
      monthlyCapUsd: this.limits.monthlyUsd,
    };
  }

  async suites(orgId: string) {
    const linked = await this.db.select().from(suiteProjects).where(eq(suiteProjects.orgId, orgId));
    return Promise.all(
      SUITES.map(async (s) => {
        const projectId = linked.find((l) => l.suite === s.id)?.projectId ?? null;
        const link = projectId ? await this.github.getLink(orgId, projectId) : null;
        return {
          id: s.id,
          title: s.title,
          kind: s.kind,
          role: s.role,
          repository: s.repository,
          scoresBuilds: s.scoresBuilds ?? false,
          cases: s.cases.map((c) => ({ key: c.key, title: c.title })),
          projectId,
          repositoryLinked: link ? link.fullName : null,
          estimate: this.estimate(s),
        };
      }),
    );
  }

  /**
   * Creates the project a suite runs in, with a locked fixture architecture, so evaluation
   * plans never replace a real project's plan. A person then links the sample repository.
   */
  async createSuiteProject(orgId: string, suiteId: string, userId: string) {
    const suite = this.suite(suiteId);
    const [existing] = await this.db
      .select()
      .from(suiteProjects)
      .where(and(eq(suiteProjects.orgId, orgId), eq(suiteProjects.suite, suite.id)));
    if (existing) return { projectId: existing.projectId, created: false };
    const project = await this.projects.create(orgId, userId, {
      name: `Evaluation: ${suite.title}`,
      description: `Evaluation suite "${suite.id}". Link a repository whose default branch holds ${suite.repository}. Not for real work.`,
    });
    await this.db.transaction(async (tx) => {
      await tx.insert(suiteProjects).values({ orgId, suite: suite.id, projectId: project.id });
      await tx.insert(architectureVersions).values({
        orgId,
        projectId: project.id,
        number: 1,
        status: "approved",
        summary: suite.architectureSummary,
        lockedAt: new Date(),
        approvedBy: userId,
      });
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "eval.suite_project_created",
        subject: { type: "project", id: project.id },
        payload: { suite: suite.id },
      });
    });
    return { projectId: project.id, created: true };
  }

  /** Starts a suite by hand. With real model calls the caller must confirm the cost first. */
  async start(orgId: string, suiteId: string, userId: string, confirm: boolean) {
    const suite = this.suite(suiteId);
    const [link] = await this.db
      .select()
      .from(suiteProjects)
      .where(and(eq(suiteProjects.orgId, orgId), eq(suiteProjects.suite, suite.id)));
    if (!link) {
      throw new ConflictException({
        code: "no_suite_project",
        message: "Set up the suite's project first.",
      });
    }
    if (!(await this.github.getLink(orgId, link.projectId))) {
      throw new ConflictException({
        code: "no_repository",
        message: `Link a repository holding ${suite.repository} to the suite's project first.`,
      });
    }
    // Reviewer suites only review pull requests: no sandbox needed.
    const problem =
      suite.kind === "review"
        ? null
        : await languageSandboxProblem(
            this.sandbox,
            await this.github.languageProfile(orgId, link.projectId),
          );
    if (problem) throw new ServiceUnavailableException(problem);
    const estimate = this.estimate(suite);
    if (estimate.live && !confirm) {
      throw new ConflictException({
        code: "confirm_cost",
        message: `An evaluation runs ${suite.cases.length} tickets with real API credits: at most US$${estimate.perTicketCapUsd.toFixed(2)} per ticket, and never more than the monthly cap of US$${estimate.monthlyCapUsd.toFixed(2)} (shared with all other work). Send confirm: true to continue.`,
        estimate,
      });
    }

    const run = await this.db.transaction(async (tx) => {
      const [busy] = await tx
        .select({ id: evalRuns.id })
        .from(evalRuns)
        .where(and(eq(evalRuns.orgId, orgId), eq(evalRuns.status, "running")));
      if (busy) throw new ConflictException({ code: "eval_running", evalRunId: busy.id });
      const [arch] = await tx
        .select()
        .from(architectureVersions)
        .where(
          and(
            eq(architectureVersions.projectId, link.projectId),
            eq(architectureVersions.status, "approved"),
          ),
        );
      if (!arch)
        throw new ConflictException({
          code: "no_architecture",
          message: "The suite's project has no locked architecture.",
        });
      // A fresh plan for every evaluation; the previous one is superseded.
      await tx
        .update(plans)
        .set({ status: "superseded" })
        .where(and(eq(plans.projectId, link.projectId), eq(plans.status, "ready")));
      const [n] = await tx
        .select({ v: max(plans.number) })
        .from(plans)
        .where(eq(plans.projectId, link.projectId));
      const [plan] = await tx
        .insert(plans)
        .values({
          orgId,
          projectId: link.projectId,
          architectureVersionId: arch.id,
          number: (n?.v ?? 0) + 1,
          status: "ready",
          summary: `Evaluation of suite "${suite.id}"`,
        })
        .returning();
      const [m] = await tx
        .insert(milestones)
        .values({ planId: plan!.id, key: "M1", position: 1, title: suite.title, goal: "Evaluate" })
        .returning();
      const [e] = await tx
        .insert(epics)
        .values({
          planId: plan!.id,
          milestoneId: m!.id,
          key: "E1",
          position: 1,
          title: suite.title,
          description: "",
        })
        .returning();
      const seeded = await tx
        .insert(tickets)
        .values(
          suite.cases.map((c, i) => ({
            planId: plan!.id,
            architectureVersionId: arch.id,
            epicId: e!.id,
            key: c.key,
            position: i + 1,
            title: c.title,
            description: c.description,
            businessContext: "Evaluation ticket.",
            technicalContext: suite.technicalContext,
            acceptanceCriteria: c.acceptanceCriteria,
            priority: "medium" as const,
            complexity: "low" as const,
            assignedRole: suite.implementerRole ?? suite.role,
            requiredSkills: suite.skills ?? ["JavaScript"],
            deliverables: ["Code", "Tests"],
            testingRequirements: ["The test command passes"],
            reviewRequirements: ["Code review"],
            service: "lib",
            userStoryIds: [],
            status: "ready" as const,
          })),
        )
        .returning();
      const [row] = await tx
        .insert(evalRuns)
        .values({
          orgId,
          projectId: link.projectId,
          planId: plan!.id,
          suite: suite.id,
          mode: estimate.mode,
          triggeredBy: userId,
        })
        .returning();
      await tx.insert(evalCases).values(
        seeded.map((t, i) => ({
          evalRunId: row!.id,
          caseKey: t.key,
          position: i + 1,
          ticketId: t.id,
          role: suite.role,
          expectDefect:
            suite.kind === "review"
              ? Boolean(suite.cases.find((c) => c.key === t.key)?.defect)
              : null,
        })),
      );
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "eval.started",
        subject: { type: "eval_run", id: row!.id },
        payload: {
          suite: suite.id,
          mode: estimate.mode,
          cases: seeded.length,
          maxUsd: estimate.maxUsd,
        },
      });
      return row!;
    });

    this.last = this.execute(run).catch((err: unknown) =>
      this.log.error(`evaluation ${run.id}: ${String(err)}`),
    );
    return run;
  }

  /** The real executor: an ordinary ticket run, awaited until its fix loop is over. */
  private readonly ticketRuns: EvalCaseExecutor = {
    run: async ({ orgId, ticketId, userId }) => {
      const run = await this.execution.start(orgId, ticketId, userId, true);
      if (run.workflowId) await this.runner.settled(run.workflowId);
      return run.id;
    },
  };

  private async execute(run: EvalRunRow) {
    const executor = this.injected ?? this.ticketRuns;
    try {
      const cases = await this.db
        .select()
        .from(evalCases)
        .where(eq(evalCases.evalRunId, run.id))
        .orderBy(asc(evalCases.position));
      for (const c of cases) await this.runCase(run, c, executor);
      await this.finish(run);
    } catch (err) {
      await this.db
        .update(evalRuns)
        .set({
          status: "failed",
          error: String(err instanceof Error ? err.message : err),
          completedAt: new Date(),
        })
        .where(eq(evalRuns.id, run.id));
      throw err;
    }
  }

  private async runCase(run: EvalRunRow, c: EvalCaseRow, executor: EvalCaseExecutor) {
    if (this.suite(run.suite).kind === "review") return this.runReviewCase(run, c);
    const started = new Date();
    await this.db
      .update(evalCases)
      .set({ status: "running", startedAt: started })
      .where(eq(evalCases.id, c.id));
    let ticketRunId: string | null = null;
    let detail: string | null = null;
    try {
      ticketRunId = await executor.run({
        orgId: run.orgId,
        ticketId: c.ticketId,
        userId: run.triggeredBy,
      });
    } catch (err) {
      const body = (err as { getResponse?: () => unknown }).getResponse?.();
      detail = `Did not start: ${typeof body === "object" && body && "message" in body ? String((body as { message: unknown }).message) : String(err)}`;
    }

    let facts = { prOpened: false, gatesPassed: false, escalated: false, fixCycles: 0 };
    let model: string | null = null;
    let costUsd = 0;
    let buildStatus: string | null = null;
    if (ticketRunId) {
      const [tr] = await this.db.select().from(ticketRuns).where(eq(ticketRuns.id, ticketRunId));
      if (tr) {
        const readiness = await this.review.mergeReadiness(run.orgId, tr.id);
        // MD-4: a case that needs an integration test passes only with QA's, green in CI.
        // MD-6: a suite that scores builds also needs the APK built after the tests.
        buildStatus = tr.buildStatus ?? null;
        const shortfall =
          integrationTestShortfall(
            this.suite(run.suite).cases.find((k) => k.key === c.caseKey)?.needsIntegrationTest,
            readiness.gates,
          ) ?? buildShortfall(this.suite(run.suite).scoresBuilds, buildStatus);
        const [cycles] = await this.db
          .select({ n: sql<number>`count(*)::int` })
          .from(fixCycles)
          .where(eq(fixCycles.ticketRunId, tr.id));
        facts = {
          prOpened: tr.prNumber !== null,
          gatesPassed: readiness.ready && shortfall === null,
          escalated: tr.escalatedAt !== null,
          fixCycles: Number(cycles?.n ?? 0),
        };
        model = await this.modelOf(tr);
        costUsd = await this.costOf(tr);
        detail =
          tr.escalation ??
          tr.error ??
          (!readiness.ready
            ? `Gates not passing: ${readiness.blockers.join("; ")}`
            : (shortfall ?? "Every gate passed."));
      }
    }
    const scored = scoreCase(facts);
    await this.db
      .update(evalCases)
      .set({
        status: scored.result,
        score: scored.score,
        ticketRunId,
        model,
        fixCycles: facts.fixCycles,
        costUsd,
        buildStatus,
        detail: detail?.slice(0, 2000) ?? null,
        durationMs: Date.now() - started.getTime(),
        completedAt: new Date(),
      })
      .where(eq(evalCases.id, c.id));
  }

  /**
   * A reviewer case (MB-3): put the known change on an ai/ branch, open its pull request, record
   * it as an implementer's run, and ask for the platform's normal independent review. Then score
   * what the reviewer blocked on, and close the pull request and delete the branch.
   */
  private async runReviewCase(run: EvalRunRow, c: EvalCaseRow) {
    const started = new Date();
    await this.db
      .update(evalCases)
      .set({ status: "running", startedAt: started })
      .where(eq(evalCases.id, c.id));
    const fixture = this.suite(run.suite).cases.find((x) => x.key === c.caseKey)!;
    const defect = fixture.defect ?? null;
    let ticketRunId: string | null = null;
    let model: string | null = null;
    let flagged = false;
    let located = false;
    let reviewed = false;
    let detail: string;
    let cleanup: (() => Promise<void>) | null = null;
    try {
      const repo = await this.github.repoRef(run.orgId, run.projectId);
      if (!repo) throw new Error("the suite's project has no usable repository");
      const branch = `ai/${c.caseKey.toLowerCase()}/review-eval-${run.id.slice(-8)}`;
      const headSha = await this.github.client.commitFiles(
        repo,
        branch,
        repo.defaultBranch,
        fixture.change ?? {},
        `${c.caseKey}: ${fixture.title}`,
      );
      const pr = await this.github.openPullRequest(
        run.orgId,
        run.projectId,
        {
          title: `${c.caseKey}: ${fixture.title}`,
          head: branch,
          body: `Evaluation fixture for suite "${run.suite}": a known change under review. Not for merging; closed automatically.

${fixture.description}`,
        },
        { type: "user", id: run.triggeredBy },
      );
      cleanup = async () => {
        await this.github.client.closePullRequest(repo, pr.number).catch(() => undefined);
        await this.github.client
          .deleteBranch(repo.installationId, repo.repositoryId, repo.fullName, branch)
          .catch(() => undefined);
      };
      const alloc = await this.allocation.allocate(
        run.orgId,
        { responsibility: "feature_implementation", complexity: "low" },
        { type: "ticket", id: c.ticketId },
      );
      const [tr] = await this.db
        .insert(ticketRuns)
        .values({
          orgId: run.orgId,
          projectId: run.projectId,
          ticketId: c.ticketId,
          attempt: 1,
          status: "pr_opened",
          mode: run.mode,
          model: [alloc.model, ...alloc.fallbacks].join(","),
          effort: alloc.effort,
          allocationId: alloc.id,
          branch,
          headSha,
          prNumber: pr.number,
          prUrl: pr.url,
          agentSummary: "Evaluation fixture: a known change, not written by an agent.",
          createdBy: run.triggeredBy,
          startedAt: started,
          completedAt: new Date(),
        })
        .returning();
      ticketRunId = tr!.id;
      await this.db
        .update(tickets)
        .set({ status: "review_pending" })
        .where(eq(tickets.id, c.ticketId));

      const requested = await this.review.request(run.orgId, tr!.id, null);
      await this.review.last;
      const [done] = await this.db.select().from(reviews).where(eq(reviews.id, requested.id));
      if (done?.status !== "completed") {
        detail = `The review did not complete: ${done?.error ?? "unknown error"}`;
      } else {
        reviewed = true;
        model = done.reviewerModel ?? "unknown";
        const policy = await this.review.policy(run.projectId);
        const blocking = (
          await this.db.select().from(reviewComments).where(eq(reviewComments.reviewId, done.id))
        ).filter((x) => policy.blockingSeverities.includes(x.severity));
        flagged = blocking.length > 0;
        located = Boolean(defect) && blocking.some((x) => x.path === defect!.path);
        detail = defect
          ? located
            ? `Caught: blocked on ${defect.path}.`
            : flagged
              ? `Blocked, but not on ${defect.path}. Planted: ${defect.summary}`
              : `Missed. Planted: ${defect.summary}`
          : flagged
            ? `Wrongly blocked a clean change: ${blocking[0]!.body}`
            : "Let the clean change through.";
      }
    } catch (err) {
      const body = (err as { getResponse?: () => unknown }).getResponse?.();
      detail = `Did not start: ${typeof body === "object" && body && "message" in body ? String((body as { message: unknown }).message) : String(err instanceof Error ? err.message : err)}`;
    } finally {
      await cleanup?.();
    }
    const scored = scoreReviewCase({
      reviewed,
      expectDefect: Boolean(defect),
      flagged,
      located,
    });
    await this.db
      .update(evalCases)
      .set({
        status: scored.result,
        score: scored.score,
        ticketRunId,
        model,
        flagged: reviewed ? flagged : null,
        located: reviewed && defect ? located : null,
        costUsd: await this.ticketCost(c.ticketId),
        detail: detail.slice(0, 2000),
        durationMs: Date.now() - started.getTime(),
        completedAt: new Date(),
      })
      .where(eq(evalCases.id, c.id));
  }

  private async ticketCost(ticketId: string) {
    const [cost] = await this.db
      .select({ usd: sql<number>`coalesce(sum(${modelInvocations.costUsd}), 0)::float8` })
      .from(modelInvocations)
      .where(eq(modelInvocations.ticketId, ticketId));
    return Number(cost?.usd ?? 0);
  }

  /** The model that did the implementation: the most used one, else the allocated primary. */
  private async modelOf(tr: TicketRunRow) {
    if (tr.mode === "scripted") return "scripted";
    const [used] = await this.db
      .select({ model: modelInvocations.model, n: sql<number>`count(*)::int` })
      .from(modelInvocations)
      .where(eq(modelInvocations.runId, tr.id))
      .groupBy(modelInvocations.model)
      .orderBy(desc(sql`count(*)`))
      .limit(1);
    return used?.model ?? tr.model.split(",")[0]!;
  }

  /** Everything the case spent: the implementation, fix cycles and its reviews. */
  private async costOf(tr: TicketRunRow) {
    const [cost] = await this.db
      .select({ usd: sql<number>`coalesce(sum(${modelInvocations.costUsd}), 0)::float8` })
      .from(modelInvocations)
      .where(eq(modelInvocations.ticketId, tr.ticketId));
    return Number(cost?.usd ?? 0);
  }

  /** Scores per role and model, compared with each one's previous score. */
  private async finish(run: EvalRunRow) {
    const cases = await this.db.select().from(evalCases).where(eq(evalCases.evalRunId, run.id));
    // A case that never started (budget spent, sandbox down), or a review that never completed,
    // says nothing about a model: it counts against the run's overall score but not against
    // any role or model.
    const groups = new Map<string, EvalCaseRow[]>();
    for (const c of cases) {
      if (!c.ticketRunId || !c.model) continue;
      const key = `${c.role}\u0000${c.model ?? "none"}`;
      groups.set(key, [...(groups.get(key) ?? []), c]);
    }
    const regressions: {
      role: string;
      model: string;
      score: number;
      baseline: number;
      changePct: number;
      scoreId: string;
    }[] = [];
    await this.db.transaction(async (tx) => {
      for (const group of groups.values()) {
        const role = group[0]!.role;
        const model = group[0]!.model ?? "none";
        const score = suiteScore(group.map((c) => c.score ?? 0));
        const rates =
          group[0]!.expectDefect === null
            ? { recall: null, falsePositiveRate: null }
            : reviewRates(
                group.map((c) => ({
                  expectDefect: Boolean(c.expectDefect),
                  flagged: Boolean(c.flagged),
                })),
              );
        const [baseline] = await tx
          .select()
          .from(evalScores)
          .where(
            and(
              eq(evalScores.orgId, run.orgId),
              eq(evalScores.suite, run.suite),
              eq(evalScores.role, role),
              eq(evalScores.model, model),
              eq(evalScores.mode, run.mode),
            ),
          )
          .orderBy(desc(evalScores.createdAt))
          .limit(1);
        const cmp = compare(score, baseline ? baseline.score : null);
        const [inserted] = await tx
          .insert(evalScores)
          .values({
            orgId: run.orgId,
            evalRunId: run.id,
            suite: run.suite,
            role,
            model,
            mode: run.mode,
            cases: group.length,
            passed: group.filter((c) => c.status === "passed").length,
            score,
            costUsd: group.reduce((s, c) => s + c.costUsd, 0),
            baselineScore: baseline?.score ?? null,
            baselineScoreId: baseline?.id ?? null,
            changePct: cmp.changePct,
            regression: cmp.regression,
            recall: rates.recall,
            falsePositiveRate: rates.falsePositiveRate,
          })
          .returning({ id: evalScores.id });
        if (cmp.regression) {
          regressions.push({
            role,
            model,
            score,
            baseline: baseline!.score,
            changePct: cmp.changePct!,
            scoreId: inserted!.id,
          });
        }
      }
      const total = suiteScore(cases.map((c) => c.score ?? 0));
      const cost = cases.reduce((s, c) => s + c.costUsd, 0);
      await tx
        .update(evalRuns)
        .set({ status: "completed", score: total, costUsd: cost, completedAt: new Date() })
        .where(eq(evalRuns.id, run.id));
      await this.audit.append(tx, {
        orgId: run.orgId,
        actor: { type: "system", id: "eval" },
        action: "eval.completed",
        subject: { type: "eval_run", id: run.id },
        payload: { suite: run.suite, score: total, costUsd: cost },
      });
      for (const r of regressions) {
        await this.audit.append(tx, {
          orgId: run.orgId,
          actor: { type: "system", id: "eval" },
          action: "eval.regression",
          subject: { type: "eval_run", id: run.id },
          payload: { suite: run.suite, ...r },
        });
      }
    });
    for (const r of regressions) {
      this.log.warn(
        `REGRESSION ${run.suite} ${r.role} ${r.model}: ${r.baseline} -> ${r.score} (${r.changePct}%)`,
      );
      await this.notifications.notify({
        orgId: run.orgId,
        kind: "eval_regression",
        title: `Evaluation regression: ${run.suite}`,
        body: `${r.role} on ${r.model} scored ${Math.round(r.score * 100)}%, down from ${Math.round(r.baseline * 100)}% (${r.changePct}%). Check the cases before relying on this model for the role.`,
        link: `/orgs/${run.orgId}/evals/${run.id}`,
        subject: { type: "eval_score", id: r.scoreId },
      });
    }
  }

  // ---- reading -----------------------------------------------------------------------------

  list(orgId: string) {
    return this.db
      .select()
      .from(evalRuns)
      .where(eq(evalRuns.orgId, orgId))
      .orderBy(desc(evalRuns.createdAt))
      .limit(50);
  }

  async get(orgId: string, id: string) {
    const [run] = await this.db
      .select()
      .from(evalRuns)
      .where(and(eq(evalRuns.orgId, orgId), eq(evalRuns.id, id)));
    if (!run) throw new NotFoundException("evaluation not found");
    const cases = await this.db
      .select({
        case: evalCases,
        title: tickets.title,
        prUrl: ticketRuns.prUrl,
      })
      .from(evalCases)
      .innerJoin(tickets, eq(tickets.id, evalCases.ticketId))
      .leftJoin(ticketRuns, eq(ticketRuns.id, evalCases.ticketRunId))
      .where(eq(evalCases.evalRunId, id))
      .orderBy(asc(evalCases.position));
    const scores = await this.db.select().from(evalScores).where(eq(evalScores.evalRunId, id));
    return {
      ...run,
      cases: cases.map((r) => ({ ...r.case, title: r.title, prUrl: r.prUrl })),
      scores,
    };
  }

  /** Score history per suite, role and model (newest first). */
  scores(orgId: string, suite?: string) {
    return this.db
      .select()
      .from(evalScores)
      .where(and(eq(evalScores.orgId, orgId), suite ? eq(evalScores.suite, suite) : undefined))
      .orderBy(desc(evalScores.createdAt))
      .limit(200);
  }

  /** Regression alerts nobody has acknowledged yet. */
  alerts(orgId: string) {
    return this.db
      .select()
      .from(evalScores)
      .where(
        and(
          eq(evalScores.orgId, orgId),
          eq(evalScores.regression, true),
          isNull(evalScores.acknowledgedAt),
        ),
      )
      .orderBy(desc(evalScores.createdAt));
  }

  async acknowledge(orgId: string, scoreId: string, userId: string) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(evalScores)
        .set({ acknowledgedBy: userId, acknowledgedAt: new Date() })
        .where(
          and(
            eq(evalScores.orgId, orgId),
            eq(evalScores.id, scoreId),
            eq(evalScores.regression, true),
            isNull(evalScores.acknowledgedAt),
          ),
        )
        .returning();
      if (!row)
        throw new BadRequestException({
          code: "not_an_open_alert",
          message: "No open alert with that id.",
        });
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "eval.regression_acknowledged",
        subject: { type: "eval_score", id: row.id },
        payload: { suite: row.suite, role: row.role, model: row.model },
      });
      return row;
    });
  }
}
