import { Inject, Injectable, Logger } from "@nestjs/common";
import { and, desc, eq, sql } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { agentRoles, agentRoleVersions } from "../agents/agents.schema.js";
import { decisions } from "../architecture/architecture.schema.js";
import { modelInvocations } from "../gateway/gateway.schema.js";
import type { BudgetLimits } from "../gateway/budget.js";
import { BUDGET_LIMITS, GatewayService } from "../gateway/gateway.service.js";
import { RUN_TOKENS, RunTokens } from "../gateway/run-token.js";
import { CiWorkflowService } from "../github/ci-workflow.service.js";
import { FLUTTER_CHECKS } from "../github/flutter-ci-workflow.js";
import { GitHubService } from "../github/github.service.js";
import { modelRef, ModelsService } from "../models/models.service.js";
import { tickets, type TicketRow } from "../planning/planning.schema.js";
import { reviews } from "../review/review.schema.js";
import { ReviewService } from "../review/review.service.js";
import { SandboxRunner, type ExecResult, type SandboxSession } from "../sandbox/runner.js";
import { EXECUTION_CONFIG, SANDBOX_RUNNER, type ExecutionConfig } from "./config.js";
import {
  type BuildArtifactRow,
  fixCycles,
  ticketRuns,
  type TicketRunRow,
} from "./execution.schema.js";
import { decideNext, escalationSummary, type NextStep } from "./fix-loop.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { LiveLog } from "./live-log.js";
import { isTestPath, prBody, qaRunId, resultLine, tail } from "./steps.js";
import { AllocationService } from "../allocation/allocation.service.js";

export type { TicketRunInput } from "./types.js";
import type { FixTask } from "./steps.js";
import type { TicketRunInput } from "./types.js";
import { BuildsService } from "./builds.service.js";
import {
  integrationQaGuidance,
  isIntegrationTestFile,
  withIntegrationTestDependency,
} from "./flutter-integration.js";
import { implementerFor } from "./implementers.js";
import { ANDROID_BUILD, type LanguageProfile } from "./languages.js";

/** Stops a run with a reason a person can act on. */
class RunFailure extends Error {
  constructor(
    message: string,
    readonly status: "failed" | "timed_out" = "failed",
  ) {
    super(message);
  }
}

const LOG_CAP = 60_000;

const EMPTY_FACTS = {
  runOpen: false,
  ready: false,
  review: null,
  blockingComments: 0,
  failedChecks: 0,
  cyclesDone: 0,
  maxCycles: 0,
  budgetLeft: true,
};

/**
 * One ticket run in one sandbox (MA-10): clone the linked repository through the git proxy,
 * let the agent implement the ticket, run the project's tests ourselves (the agent's claim is
 * not enough), push the ai/ branch and open a pull request. Model calls go through the gateway
 * with this run's token, so the run and ticket budgets apply to every one of them.
 */
@Injectable()
export class ExecutionActivitiesService {
  private readonly log = new Logger("TicketRun");

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(GitHubService) private readonly github: GitHubService,
    @Inject(GatewayService) private readonly gateway: GatewayService,
    @Inject(ModelsService) private readonly models: ModelsService,
    @Inject(RUN_TOKENS) private readonly runTokens: RunTokens,
    @Inject(SANDBOX_RUNNER) private readonly sandbox: SandboxRunner,
    @Inject(EXECUTION_CONFIG) private readonly config: ExecutionConfig,
    @Inject(ReviewService) private readonly review: ReviewService,
    @Inject(BUDGET_LIMITS) private readonly limits: BudgetLimits,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(AllocationService) private readonly allocations: AllocationService,
    @Inject(BuildsService) private readonly builds: BuildsService,
    @Inject(CiWorkflowService) private readonly ciWorkflow: CiWorkflowService,
  ) {}

  private async update(id: string, values: Partial<typeof ticketRuns.$inferInsert>) {
    await this.db.update(ticketRuns).set(values).where(eq(ticketRuns.id, id));
  }

  async executeRun(input: TicketRunInput): Promise<TicketRunRow["status"]> {
    const [run] = await this.db
      .select()
      .from(ticketRuns)
      .where(and(eq(ticketRuns.orgId, input.orgId), eq(ticketRuns.id, input.runId)));
    if (!run) throw new Error("ticket run not found");
    if (run.status !== "queued") return run.status; // retried activity: already handled

    const [ticket] = await this.db.select().from(tickets).where(eq(tickets.id, run.ticketId));
    if (!ticket) throw new Error("ticket not found");
    const live = this.liveLog(run.id, "");
    const note = (text: string) => live.note(text);
    const stream = (text: string) => live.append(text);
    let session: SandboxSession | undefined;

    try {
      await this.update(run.id, { status: "preparing", startedAt: new Date() });
      const {
        session: opened,
        testCommand,
        allocation,
        profile,
        android,
      } = await this.workspace(run, ticket, note);
      session = opened;
      await this.update(run.id, { status: "implementing", testCommand });

      const implemented = await this.step(
        session,
        ["implement"],
        this.config.timeouts.agentMs,
        note,
        stream,
      );
      await this.update(run.id, {
        agentSummary: String(implemented.summary ?? "").slice(0, 8000),
        changedFiles: (implemented.changedFiles as string[] | undefined) ?? [],
      });
      if (implemented.status === "no_changes") throw new RunFailure("the agent made no changes");
      if (implemented.status !== "implemented") {
        throw new RunFailure(
          `the agent did not finish: ${implemented.message ?? implemented.status}`,
        );
      }

      await this.update(run.id, { status: "verifying" });
      note(`$ ${testCommand}`);
      const tests = await session.exec(["sh", "-c", testCommand], {
        cwd: "repo",
        timeoutMs: this.config.timeouts.testMs,
        outputBytes: 256 * 1024,
        onOutput: stream,
      });
      note(`(exit ${tests.exitCode ?? "none"})`);
      await this.update(run.id, {
        testExitCode: tests.exitCode,
        testOutput: tail(tests.stdout + tests.stderr, 20_000),
      });
      if (tests.timedOut) throw new RunFailure("the tests timed out", "timed_out");
      if (tests.exitCode !== 0) throw new RunFailure(`the tests failed (exit ${tests.exitCode})`);

      // MB-4: independent QA writes tests for the acceptance criteria on the same branch.
      if ((await this.review.policy(run.projectId)).qa === "required") {
        await this.qaStep(run, ticket, session, testCommand, note, stream);
      }
      // MC-4: the language's static analysis, after the tests (findings go to the fix loop).
      await this.analysisStep(run, session, profile, note, stream);
      // MD-2: Flutter apps get a debug APK.
      const artifact = await this.buildStep(run, session, profile, android, note, stream);

      await this.update(run.id, { status: "pushing" });
      const pushed = await this.step(session, ["push"], this.config.timeouts.pushMs, note, stream);
      if (pushed.status !== "pushed")
        throw new RunFailure(`push failed: ${pushed.message ?? "unknown"}`);

      const costUsd = await this.costOf(run.id);
      const pr = await this.github.openPullRequest(
        run.orgId,
        run.projectId,
        {
          title: `${ticket.key}: ${ticket.title}`,
          head: run.branch,
          body: prBody({
            ticket,
            summary: String(implemented.summary ?? ""),
            testCommand,
            tests,
            model: allocation.ref,
            mode: run.mode,
            costUsd,
            runId: run.id,
          }),
        },
        { type: "agent_run", id: run.id },
      );
      await this.finish(run, "pr_opened", "review_pending", {
        headSha: String(pushed.head ?? ""),
        prNumber: pr.number,
        prUrl: pr.url,
        log: await live.stop(),
      });
      await this.announceBuild(run, artifact, String(pushed.head ?? ""));
      // Submit for independent review (spec 10.1), by another agent one tier higher.
      await session.close().catch(() => undefined);
      session = undefined;
      try {
        await this.review.request(run.orgId, run.id, null);
        await this.review.last;
      } catch (err) {
        this.log.warn(`run ${run.id}: review not started: ${String(err)}`);
      }
      return "pr_opened";
    } catch (err) {
      const status = err instanceof RunFailure ? err.status : "failed";
      const message = err instanceof Error ? err.message : String(err);
      if (!(err instanceof RunFailure)) this.log.error(`run ${run.id}: ${message}`);
      note(`error: ${message}`);
      await this.finish(run, status, "ready", {
        error: message.slice(0, 2000),
        log: await live.stop(),
      });
      return status;
    } finally {
      await session?.close().catch(() => undefined);
    }
  }

  /** Gathers the facts and decides the fix loop's next step. */
  async nextStep(input: TicketRunInput): Promise<NextStep> {
    const run = await this.load(input);
    if (run.status !== "pr_opened") return decideNext({ ...EMPTY_FACTS, runOpen: false });
    const found = await this.review.openFindings(run);
    const cycles = await this.db
      .select({ id: fixCycles.id })
      .from(fixCycles)
      .where(eq(fixCycles.ticketRunId, run.id));
    return decideNext({
      runOpen: true,
      ready: found.ready,
      review: found.review
        ? { status: found.review.status, outcome: found.review.outcome, error: found.review.error }
        : null,
      blockingComments: found.comments.length,
      failedChecks: found.failedChecks.length,
      qa:
        found.policy.qa === "required" && (run.qaStatus === "failed" || run.qaStatus === "error")
          ? run.qaStatus
          : null,
      analysis:
        found.policy.analysis === "required" && run.analysisStatus === "failed" ? "failed" : null,
      build: found.policy.build === "required" && run.buildStatus === "failed" ? "failed" : null,
      cyclesDone: cycles.length,
      maxCycles: found.policy.maxFixCycles,
      budgetLeft: await this.budgetLeft(run),
    });
  }

  /**
   * One fix cycle (spec 10.4): the agent addresses the latest findings on the same branch, the
   * platform re-runs the tests, pushes, and requests a new review round. A cycle whose tests fail
   * pushes nothing; it still counts toward the limit.
   */
  async fixCycle(args: {
    input: TicketRunInput;
    cycle: number;
    trigger: "review" | "qa" | "analysis" | "build" | "ci";
  }): Promise<string> {
    const run = await this.load(args.input);
    const [existing] = await this.db
      .select()
      .from(fixCycles)
      .where(and(eq(fixCycles.ticketRunId, run.id), eq(fixCycles.cycle, args.cycle)));
    if (existing) return existing.status; // retried activity: already handled
    const [ticket] = await this.db.select().from(tickets).where(eq(tickets.id, run.ticketId));
    const found = await this.review.openFindings(run);
    const [previous] = await this.db
      .select()
      .from(fixCycles)
      .where(eq(fixCycles.ticketRunId, run.id))
      .orderBy(desc(fixCycles.cycle))
      .limit(1);
    const fix: FixTask = {
      cycle: args.cycle,
      comments: found.comments.map((c) => ({
        severity: c.severity,
        category: c.category,
        path: c.path,
        line: c.line,
        body: c.body,
        suggestion: c.suggestion,
      })),
      failedChecks: found.failedChecks.map((g) => ({
        name: g.label,
        summary: g.summary,
        detailsUrl: g.detailsUrl ?? null,
      })),
      reviewSummary: found.review?.summary ?? null,
      previousFailure:
        previous?.status === "failed"
          ? (previous.error ?? "the previous fix attempt failed")
          : null,
      buildFailure:
        run.buildStatus === "failed" && run.buildCommand
          ? { command: run.buildCommand, output: tail(run.buildOutput ?? "", 6000) }
          : null,
      analysisFailure:
        run.analysisStatus === "failed" && run.analysisCommand
          ? { command: run.analysisCommand, output: tail(run.analysisOutput ?? "", 6000) }
          : null,
      qaFailure:
        run.qaStatus === "failed"
          ? {
              command: run.testCommand ?? "",
              output: tail(run.qaOutput ?? "", 6000),
              files: run.qaFiles ?? [],
            }
          : null,
    };
    const [row] = await this.db
      .insert(fixCycles)
      .values({
        ticketRunId: run.id,
        cycle: args.cycle,
        trigger: args.trigger,
        addressing: fix as unknown as Record<string, unknown>,
        reviewId: found.review?.id,
        headShaBefore: run.headSha,
      })
      .returning();
    await this.db
      .update(tickets)
      .set({ status: "in_progress" })
      .where(eq(tickets.id, run.ticketId));

    const live = this.liveLog(run.id, run.log ?? "");
    const note = (text: string) => live.note(text);
    const stream = (text: string) => live.append(text);
    note(`--- fix cycle ${args.cycle} (${args.trigger}) ---`);
    let session: SandboxSession | undefined;
    try {
      const opened = await this.workspace(run, ticket!, note, fix);
      session = opened.session;
      const implemented = await this.step(
        session,
        ["implement"],
        this.config.timeouts.agentMs,
        note,
        stream,
      );
      if (implemented.status === "no_changes") throw new RunFailure("the agent made no changes");
      if (implemented.status !== "implemented") {
        throw new RunFailure(
          `the agent did not finish: ${implemented.message ?? implemented.status}`,
        );
      }
      note(`$ ${opened.testCommand}`);
      const tests = await session.exec(["sh", "-c", opened.testCommand], {
        cwd: "repo",
        timeoutMs: this.config.timeouts.testMs,
        outputBytes: 256 * 1024,
        onOutput: stream,
      });
      note(`(exit ${tests.exitCode ?? "none"})`);
      await this.db
        .update(fixCycles)
        .set({
          testExitCode: tests.exitCode,
          agentSummary: String(implemented.summary ?? "").slice(0, 8000),
        })
        .where(eq(fixCycles.id, row!.id));
      if (tests.timedOut) throw new RunFailure("the tests timed out");
      if (tests.exitCode !== 0) throw new RunFailure(`the tests failed (exit ${tests.exitCode})`);
      await this.analysisStep(run, session, opened.profile, note, stream);
      const artifact = await this.buildStep(
        run,
        session,
        opened.profile,
        opened.android,
        note,
        stream,
      );
      const pushed = await this.step(session, ["push"], this.config.timeouts.pushMs, note, stream);
      if (pushed.status !== "pushed")
        throw new RunFailure(`push failed: ${pushed.message ?? "unknown"}`);
      const head = String(pushed.head ?? "");
      await this.announceBuild(run, artifact, head);
      await session.close().catch(() => undefined);
      session = undefined;

      const log = await live.stop();
      await this.db.transaction(async (tx) => {
        await tx
          .update(fixCycles)
          .set({ status: "pushed", headShaAfter: head, completedAt: sql`now()` })
          .where(eq(fixCycles.id, row!.id));
        await tx
          .update(ticketRuns)
          .set({
            headSha: head,
            testExitCode: tests.exitCode,
            testOutput: tail(tests.stdout + tests.stderr, 20_000),
            // QA's tests are part of the suite that just passed.
            ...(run.qaStatus === "failed" || run.qaStatus === "passed"
              ? {
                  qaStatus: "passed",
                  qaExitCode: tests.exitCode,
                  qaOutput: tail(tests.stdout + tests.stderr, 20_000),
                }
              : {}),
            changedFiles: [
              ...new Set([
                ...(run.changedFiles ?? []),
                ...((implemented.changedFiles as string[]) ?? []),
              ]),
            ],
            log,
          })
          .where(eq(ticketRuns.id, run.id));
        await tx
          .update(tickets)
          .set({ status: "review_pending" })
          .where(eq(tickets.id, run.ticketId));
        await this.audit.append(tx, {
          orgId: run.orgId,
          actor: { type: "agent_run", id: run.id },
          action: "ticket_run.fix_pushed",
          subject: { type: "ticket", id: run.ticketId },
          payload: {
            cycle: args.cycle,
            trigger: args.trigger,
            head,
            addressed: fix.comments.length,
          },
        });
      });
      // A new review round of the updated pull request.
      await this.review.request(run.orgId, run.id, null);
      await this.review.last;
      return "pushed";
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      note(`fix cycle ${args.cycle} failed: ${message}`);
      const log = await live.stop();
      await this.db.transaction(async (tx) => {
        await tx
          .update(fixCycles)
          .set({ status: "failed", error: message.slice(0, 2000), completedAt: sql`now()` })
          .where(eq(fixCycles.id, row!.id));
        await tx.update(ticketRuns).set({ log }).where(eq(ticketRuns.id, run.id));
        await tx
          .update(tickets)
          .set({ status: "changes_requested" })
          .where(eq(tickets.id, run.ticketId));
        await this.audit.append(tx, {
          orgId: run.orgId,
          actor: { type: "agent_run", id: run.id },
          action: "ticket_run.fix_failed",
          subject: { type: "ticket", id: run.ticketId },
          payload: { cycle: args.cycle, error: message.slice(0, 500) },
        });
      });
      return "failed";
    } finally {
      await session?.close().catch(() => undefined);
    }
  }

  /** Stops the loop: the ticket is Blocked with a summary a person can act on. */
  async escalate(args: { input: TicketRunInput; reason: string }): Promise<void> {
    const run = await this.load(args.input);
    if (run.escalatedAt) return;
    const [ticket] = await this.db.select().from(tickets).where(eq(tickets.id, run.ticketId));
    const found = await this.review.openFindings(run);
    const cycles = await this.db
      .select({ c: fixCycles, outcome: reviews.outcome })
      .from(fixCycles)
      .leftJoin(
        reviews,
        and(
          eq(reviews.ticketRunId, fixCycles.ticketRunId),
          eq(reviews.round, sql`${fixCycles.cycle} + 1`),
        ),
      )
      .where(eq(fixCycles.ticketRunId, run.id))
      .orderBy(fixCycles.cycle);
    const summary = escalationSummary({
      ticket: { key: ticket!.key, title: ticket!.title },
      branch: run.branch,
      prUrl: run.prUrl,
      reason: args.reason,
      openComments: found.comments.map((c) => ({
        severity: c.severity,
        path: c.path,
        line: c.line,
        body: c.body,
      })),
      failedChecks: [
        ...found.failedChecks.map((g) => ({ name: g.label, summary: g.summary })),
        ...(run.qaStatus === "failed" || run.qaStatus === "error"
          ? [
              {
                name: "QA tests (acceptance criteria)",
                summary:
                  run.qaStatus === "failed"
                    ? `QA's tests fail (exit ${run.qaExitCode})`
                    : `QA could not write tests: ${run.qaSummary ?? "unknown"}`,
              },
            ]
          : []),
        ...(found.policy.build === "required" && run.buildStatus === "failed"
          ? [
              {
                name: "Android build",
                summary: `The debug APK did not build (exit ${run.buildExitCode ?? "none"})`,
              },
            ]
          : []),
        ...(found.policy.analysis === "required" && run.analysisStatus === "failed"
          ? [
              {
                name: "Static analysis",
                summary: `${run.analysisCommand}: findings (exit ${run.analysisExitCode})`,
              },
            ]
          : []),
      ],
      cycles: cycles.map(({ c, outcome }) => ({
        cycle: c.cycle,
        trigger: c.trigger,
        status: c.status,
        headShaAfter: c.headShaAfter,
        testExitCode: c.testExitCode,
        error: c.error,
        reviewOutcome: outcome,
      })),
    });
    await this.db.transaction(async (tx) => {
      await tx
        .update(ticketRuns)
        .set({ escalation: summary, escalatedAt: sql`now()` })
        .where(eq(ticketRuns.id, run.id));
      await tx.update(tickets).set({ status: "blocked" }).where(eq(tickets.id, run.ticketId));
      await this.audit.append(tx, {
        orgId: run.orgId,
        actor: { type: "agent_run", id: run.id },
        action: "ticket_run.escalated",
        subject: { type: "ticket", id: run.ticketId },
        payload: { reason: args.reason, cycles: cycles.length, open: found.comments.length },
      });
    });
    await this.notifications.notify({
      orgId: run.orgId,
      kind: "escalation",
      title: `Escalated: ${ticket!.key}: ${ticket!.title}`,
      body: `The fix loop stopped (${args.reason}) after ${cycles.length} fix cycle(s), with ${found.comments.length} open finding(s). The ticket is blocked until a person takes over.`,
      link: `/orgs/${run.orgId}/tickets/${run.ticketId}`,
      subject: { type: "ticket_run", id: run.id },
    });
    // Tell the people watching the pull request too (best effort).
    const repo = await this.github.repoRef(run.orgId, run.projectId);
    if (repo && run.prNumber && run.headSha) {
      await this.github.client
        .createReview(repo, run.prNumber, {
          commitId: run.headSha,
          body: `### Escalated to a person\n\n${summary}`,
          comments: [],
        })
        .catch((err: unknown) => this.log.warn(`escalation not posted: ${String(err)}`));
    }
  }

  private async load(input: TicketRunInput): Promise<TicketRunRow> {
    const [run] = await this.db
      .select()
      .from(ticketRuns)
      .where(and(eq(ticketRuns.orgId, input.orgId), eq(ticketRuns.id, input.runId)));
    if (!run) throw new Error("ticket run not found");
    return run;
  }

  /** With real credits, is anything left of the ticket's budget? (The gateway enforces it too.) */
  private async budgetLeft(run: TicketRunRow): Promise<boolean> {
    if (!this.gateway.live) return true;
    const [spent] = await this.db
      .select({ usd: sql<number>`coalesce(sum(${modelInvocations.costUsd}), 0)::float8` })
      .from(modelInvocations)
      .where(
        and(eq(modelInvocations.orgId, run.orgId), eq(modelInvocations.ticketId, run.ticketId)),
      );
    return this.limits.perTicketUsd - Number(spent?.usd ?? 0) >= 0.05;
  }

  /** MD-2: a Flutter app (android/ at the root) whose build gate is not off. */
  private async isAndroidApp(run: TicketRunRow, profile: LanguageProfile): Promise<boolean> {
    if (profile.language !== "dart") return false;
    if ((await this.review.policy(run.projectId)).build === "off") return false;
    const ref = await this.github.repoRef(run.orgId, run.projectId);
    if (!ref) return false;
    try {
      const root = await this.github.client.listRootFiles(ref, run.branch);
      return root.includes("android");
    } catch {
      try {
        return (await this.github.client.listRootFiles(ref, ref.defaultBranch)).includes("android");
      } catch {
        return false;
      }
    }
  }

  /**
   * MD-2: builds a Flutter app's debug APK after the tests and analysis, and stores it. A failing
   * build never stops the pull request: with the gate "required" it goes to the fix loop.
   */
  private async buildStep(
    run: TicketRunRow,
    session: SandboxSession,
    profile: LanguageProfile,
    android: boolean,
    note: (t: string) => void,
    stream: (t: string) => void,
  ): Promise<BuildArtifactRow | null> {
    if (profile.language !== "dart") return null;
    const policy = await this.review.policy(run.projectId);
    const skip = async (summary: string) => {
      note(`--- build skipped: ${summary} ---`);
      await this.update(run.id, {
        buildStatus: "skipped",
        buildCommand: null,
        buildExitCode: null,
        buildOutput: null,
        buildDurationMs: null,
        buildSummary: summary,
      });
      return null;
    };
    if (policy.build === "off") return skip("the build is switched off for this project");
    if (!android) return skip("not an Android app (no android/ folder)");
    note("--- android build ---");
    note(`$ ${ANDROID_BUILD.command}`);
    const started = Date.now();
    const r = await session.exec(["sh", "-c", ANDROID_BUILD.command], {
      cwd: "repo",
      timeoutMs: this.config.timeouts.buildMs ?? 30 * 60_000,
      outputBytes: 512 * 1024,
      onOutput: stream,
    });
    const durationMs = Date.now() - started;
    note(`(exit ${r.exitCode ?? "none"}, ${Math.round(durationMs / 1000)} s)`);
    const apkPath = `repo/${ANDROID_BUILD.apkPath}`;
    const apk = r.exitCode === 0 ? (await session.readFiles(apkPath)).get(apkPath) : undefined;
    const passed = r.exitCode === 0 && apk !== undefined;
    await this.update(run.id, {
      buildStatus: passed ? "passed" : "failed",
      buildCommand: ANDROID_BUILD.command,
      buildExitCode: r.exitCode,
      buildOutput: tail(r.stdout + r.stderr, 20_000),
      buildDurationMs: durationMs,
      buildSummary: r.timedOut
        ? "the build timed out"
        : r.exitCode === 0 && !apk
          ? `the build finished but ${ANDROID_BUILD.apkPath} is missing`
          : null,
    });
    if (!passed) return null;
    const artifact = await this.builds.storeApk(run, apk);
    note(`built ${artifact.name}: ${artifact.sizeBytes} bytes, sha256 ${artifact.sha256}`);
    return artifact;
  }

  /** After the push: the build records its commit and the pull request hears about it. */
  private async announceBuild(run: TicketRunRow, artifact: BuildArtifactRow | null, head: string) {
    if (!artifact) return;
    try {
      const updated = await this.builds.attachHead(artifact.id, head);
      const [fresh] = await this.db.select().from(ticketRuns).where(eq(ticketRuns.id, run.id));
      await this.builds.commentOnPullRequest(fresh ?? run, updated ?? artifact);
    } catch (err) {
      this.log.warn(`run ${run.id}: build not announced: ${String(err)}`);
    }
  }

  /**
   * MC-4: runs the language's static analyser in the run's sandbox (dependencies are installed
   * by the tests) and records the result. Findings never stop the pull request: with the gate
   * "required" they are a finding for the fix loop, like failing QA tests.
   */
  private async analysisStep(
    run: TicketRunRow,
    session: SandboxSession,
    profile: LanguageProfile,
    note: (t: string) => void,
    stream: (t: string) => void,
  ) {
    const policy = await this.review.policy(run.projectId);
    if (policy.analysis === "off") {
      await this.update(run.id, {
        analysisStatus: "skipped",
        analysisCommand: null,
        analysisExitCode: null,
        analysisOutput: null,
        analysisSummary: "static analysis is switched off for this project",
      });
      return;
    }
    const plan = await profile.analysis(repoReader(session));
    if ("skip" in plan) {
      note(`--- static analysis skipped: ${plan.skip} ---`);
      await this.update(run.id, {
        analysisStatus: "skipped",
        analysisCommand: null,
        analysisExitCode: null,
        analysisOutput: null,
        analysisSummary: plan.skip,
      });
      return;
    }
    note("--- static analysis ---");
    note(`$ ${plan.command}`);
    const r = await session.exec(["sh", "-c", plan.command], {
      cwd: "repo",
      timeoutMs: this.config.timeouts.testMs,
      outputBytes: 256 * 1024,
      onOutput: stream,
    });
    note(`(exit ${r.exitCode ?? "none"})`);
    await this.update(run.id, {
      analysisStatus: r.exitCode === 0 ? "passed" : "failed",
      analysisCommand: plan.command,
      analysisExitCode: r.exitCode,
      analysisOutput: tail(r.stdout + r.stderr, 20_000),
      analysisSummary: r.timedOut ? "the analyser timed out" : null,
    });
  }

  /**
   * MB-4: a QA agent (its own instructions, model allocation and gateway token, so its own
   * per-run cap within the ticket's) adds tests for the acceptance criteria; the platform keeps
   * only test files, checks the commit, and runs the whole test command again. Failing QA tests
   * do not stop the pull request: they are a finding for the fix loop, like a review comment.
   */
  private async qaStep(
    run: TicketRunRow,
    ticket: TicketRow,
    session: SandboxSession,
    testCommand: string,
    note: (t: string) => void,
    stream: (t: string) => void,
  ) {
    note("--- QA: tests for the acceptance criteria ---");
    const alloc = await this.allocations.allocate(
      run.orgId,
      {
        responsibility: "unit_test_generation",
        complexity: ticket.complexity,
        attempt: run.attempt,
      },
      { type: "ticket", id: run.ticketId },
    );
    const model = await this.models.getModel(alloc.model);
    if (!model) {
      await this.update(run.id, {
        qaStatus: "error",
        qaSummary: `model ${alloc.model} is not in the registry`,
        qaModel: alloc.model,
      });
      return;
    }
    const token = await this.runTokens.mint(
      {
        orgId: run.orgId,
        runId: qaRunId(run.id),
        ticketId: run.ticketId,
        models: [alloc.model, ...alloc.fallbacks],
        effort: alloc.effort,
      },
      Math.ceil((this.config.timeouts.agentMs + this.config.timeouts.testMs) / 1000) + 600,
    );
    await session.writeSecret("qa-gateway-token", token);
    const file = (await session.readFiles(".aiem/task.json")).get(".aiem/task.json");
    const task = JSON.parse(file!.toString("utf8")) as Record<string, unknown> & {
      implementer?: { qaGuidance?: string };
    };
    // MD-4: for a Flutter app, whether QA may add integration tests (only if CI runs them).
    const integration = await this.integrationTests(run);
    if (integration.flutter) {
      note(
        integration.ciRunsThem
          ? `QA may add integration tests: the "${FLUTTER_CHECKS.android}" CI check runs them`
          : "QA adds no integration tests: no CI workflow on the default branch runs them",
      );
    }
    await session.writeFiles({
      ".aiem/task.json": JSON.stringify({
        ...task,
        qa: { model: model.modelId, integrationTests: integration.ciRunsThem },
        ...(integration.flutter && task.implementer
          ? {
              implementer: {
                ...task.implementer,
                qaGuidance:
                  (task.implementer.qaGuidance ?? "") +
                  integrationQaGuidance(integration.ciRunsThem, FLUTTER_CHECKS.android),
              },
            }
          : {}),
      }),
    });

    const r = await this.step(session, ["qa"], this.config.timeouts.agentMs, note, stream);
    const files = (r.files as string[] | undefined) ?? [];
    const dropped = (r.dropped as string[] | undefined) ?? [];
    if (dropped.length) note(`QA changes outside test files were discarded: ${dropped.join(", ")}`);
    if (!["tests_added", "no_tests"].includes(String(r.status))) {
      await this.update(run.id, {
        qaStatus: "error",
        qaSummary: String(r.summary || r.message || r.status).slice(0, 4000),
        qaModel: alloc.model,
        qaFiles: files,
      });
      return;
    }
    // Defence in depth: the QA commit may touch test files only (hooks are not trusted).
    if (files.length) {
      const diff = await session.exec(
        [
          "git",
          "-c",
          "core.hooksPath=/dev/null",
          "diff",
          "--no-renames",
          "--name-status",
          "HEAD~1",
          "HEAD",
        ],
        { cwd: "repo", timeoutMs: 30_000 },
      );
      const bad = diff.stdout
        .split("\n")
        .filter(Boolean)
        .filter((l) => l.startsWith("D") || !isTestPath(l.slice(1).trim()));
      if (diff.exitCode !== 0 || bad.length) {
        await session.exec(["git", "reset", "-q", "--hard", "HEAD~1"], {
          cwd: "repo",
          timeoutMs: 30_000,
        });
        await this.update(run.id, {
          qaStatus: "error",
          qaSummary: `the QA commit changed files outside tests (${bad.join(", ") || "unreadable"}); it was removed`,
          qaModel: alloc.model,
        });
        return;
      }
    }
    // MD-4: integration tests need the integration_test SDK package; QA may not edit pubspec.yaml,
    // so the platform adds that one dev dependency itself, in its own commit.
    if (integration.ciRunsThem && files.some(isIntegrationTestFile)) {
      await this.addIntegrationTestDependency(session, note);
    }
    note(`$ ${testCommand}`);
    const tests = await session.exec(["sh", "-c", testCommand], {
      cwd: "repo",
      timeoutMs: this.config.timeouts.testMs,
      outputBytes: 256 * 1024,
      onOutput: stream,
    });
    note(`(exit ${tests.exitCode ?? "none"})`);
    await this.update(run.id, {
      qaStatus: tests.exitCode === 0 ? "passed" : "failed",
      qaExitCode: tests.exitCode,
      qaFiles: files,
      qaSummary: String(r.summary ?? "").slice(0, 4000),
      qaModel: alloc.model,
      qaOutput: tail(tests.stdout + tests.stderr, 20_000),
    });
  }

  /** MD-4: a Flutter app's QA may add integration tests when CI runs them on an emulator. */
  private async integrationTests(run: TicketRunRow) {
    const link = await this.github.getLink(run.orgId, run.projectId);
    if (link?.language !== "dart") return { flutter: false, ciRunsThem: false };
    const repo = await this.github.repoRef(run.orgId, run.projectId);
    if (!repo) return { flutter: true, ciRunsThem: false };
    const checks = await this.ciWorkflow.expectedChecks(
      run.orgId,
      run.projectId,
      repo,
      repo.defaultBranch,
    );
    return { flutter: true, ciRunsThem: checks.includes(FLUTTER_CHECKS.android) };
  }

  private async addIntegrationTestDependency(session: SandboxSession, note: (t: string) => void) {
    const pubspec = (await session.readFiles("repo/pubspec.yaml")).get("repo/pubspec.yaml");
    const updated = pubspec ? withIntegrationTestDependency(pubspec.toString("utf8")) : null;
    if (!updated) return;
    await session.writeFiles({ "repo/pubspec.yaml": updated });
    const r = await session.exec(
      [
        "git",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "user.name=AIEM Platform",
        "-c",
        "user.email=platform@aiem.invalid",
        "commit",
        "-q",
        "-m",
        "Add the integration_test dev dependency (for QA's integration tests)",
        "--",
        "pubspec.yaml",
      ],
      { cwd: "repo", timeoutMs: 30_000 },
    );
    note(
      r.exitCode === 0
        ? "Added the integration_test dev dependency to pubspec.yaml"
        : `Could not add the integration_test dev dependency: ${r.stderr.trim()}`,
    );
  }

  /**
   * Opens a sandbox for this run with run-scoped credentials, clones the repository (a fix
   * cycle checks out the run's existing branch) and decides the test command.
   */
  private async workspace(
    run: TicketRunRow,
    ticket: TicketRow,
    note: (t: string) => void,
    fix?: FixTask,
  ): Promise<{
    session: SandboxSession;
    testCommand: string;
    allocation: Awaited<ReturnType<ExecutionActivitiesService["allocation"]>>;
    profile: LanguageProfile;
    /** MD-2: a Flutter app with an android/ folder, built after the tests. */
    android: boolean;
  }> {
    const allocation = await this.allocation(run);
    const apiUrl = this.config.sandboxApiUrl.replace(/\/$/, "");
    const apiHost = new URL(apiUrl).host;
    const gatewayToken = await this.runTokens.mint(
      {
        orgId: run.orgId,
        runId: run.id,
        ticketId: run.ticketId,
        models: allocation.models,
        effort: allocation.effort,
      },
      Math.ceil((this.config.timeouts.agentMs + this.config.timeouts.testMs) / 1000) + 600,
    );
    const git = await this.github.mintGitCredentials(
      run.orgId,
      run.projectId,
      {
        mode: "push",
        subject: run.id,
        actorType: "agent_run",
        pushPrefix: `refs/heads/${run.branch.slice(0, run.branch.lastIndexOf("/") + 1)}`,
        ttlSeconds: 2 * 60 * 60,
      },
      apiUrl,
    );
    const link = await this.github.getLink(run.orgId, run.projectId);
    // MC-1: the project's language decides the image, the package hosts and the test command.
    const profile = await this.github.languageProfile(run.orgId, run.projectId);
    note(`language: ${profile.label} (${profile.image})`);

    // MD-2: a Flutter app is built after its tests, so its whole run uses the Android build
    // image (Flutter plus the Android SDK), with the build's hosts and room.
    const android = await this.isAndroidApp(run, profile);
    if (android) note(`android build: ${ANDROID_BUILD.image}`);
    const session = await this.sandbox.open({
      runId: run.id,
      image: android ? ANDROID_BUILD.image : profile.image,
      allowHosts: [
        ...(this.config.allowHosts ?? (android ? ANDROID_BUILD.allowHosts : profile.allowHosts)),
        apiHost,
      ],
      ...(android ? ANDROID_BUILD.limits : {}),
      env: { GIT_TERMINAL_PROMPT: "0", AIEM_RUN_ID: run.id },
    });
    await session.writeSecret("git-token", git.token);
    await session.writeSecret("gateway-token", gatewayToken);

    // MC-5: the implementer configuration for the project's language, and the locked
    // architecture decisions it follows (state management, routing, ...).
    const implementer = implementerFor(profile.language);
    const [roleVersion] = await this.db
      .select({ version: agentRoleVersions.version })
      .from(agentRoleVersions)
      .innerJoin(agentRoles, eq(agentRoles.id, agentRoleVersions.roleId))
      .where(eq(agentRoles.key, implementer.key))
      .orderBy(desc(agentRoleVersions.version))
      .limit(1);
    const architecture = await this.db
      .select({
        category: decisions.category,
        title: decisions.title,
        selected: decisions.selected,
      })
      .from(decisions)
      .where(eq(decisions.versionId, ticket.architectureVersionId));
    if (!fix) {
      await this.update(run.id, {
        implementerRole: implementer.key,
        implementerRoleVersion: roleVersion?.version ?? null,
      });
    }
    note(`implementer: ${implementer.name}${roleVersion ? ` v${roleVersion.version}` : ""}`);

    const task = {
      runId: run.id,
      mode: run.mode,
      model: allocation.modelId,
      maxTurns: this.config.maxTurns,
      gatewayUrl: `${apiUrl}/gateway/anthropic`,
      branch: run.branch,
      /** Fix cycles continue the existing branch; the first run creates it. */
      existingBranch: Boolean(fix),
      fix: fix ?? null,
      repo: { remoteUrl: git.remoteUrl, defaultBranch: link!.defaultBranch },
      author: { name: "AIEM Agent", email: "agent@aiem.invalid" },
      testCommand: "",
      implementer: {
        key: implementer.key,
        language: profile.label,
        guidance: implementer.guidance,
        qaGuidance: implementer.qaGuidance,
      },
      architecture: architecture
        .filter((d) => d.selected)
        .map((d) => ({ category: d.category, choice: d.selected, title: d.title })),
      ticket: {
        key: ticket.key,
        title: ticket.title,
        description: ticket.description,
        businessContext: ticket.businessContext,
        technicalContext: ticket.technicalContext,
        acceptanceCriteria: ticket.acceptanceCriteria,
        testingRequirements: ticket.testingRequirements,
        deliverables: ticket.deliverables,
      },
    };
    await session.writeFiles({ ".aiem/task.json": JSON.stringify(task) });

    let prepared: Record<string, unknown>;
    try {
      prepared = await this.step(session, ["prepare"], this.config.timeouts.prepareMs, note);
    } catch (err) {
      await session.close().catch(() => undefined);
      throw err;
    }
    if (prepared.status !== "prepared") {
      await session.close().catch(() => undefined);
      throw new RunFailure(`cloning failed: ${prepared.message ?? "unknown"}`);
    }

    // The platform decides how the project is tested, and runs it itself afterwards.
    const testCommand = await profile.testCommand(repoReader(session));
    if (!testCommand) {
      await session.close().catch(() => undefined);
      throw new RunFailure(
        `the repository has no test command for ${profile.label} (${profile.noTestsHint})`,
      );
    }
    await session.writeFiles({ ".aiem/task.json": JSON.stringify({ ...task, testCommand }) });
    return { session, testCommand, allocation, profile, android };
  }

  /** Runs one agent-runner step and returns its AIEM_RESULT line. */
  /** A live log for a run: written to the run's row about once a second while it works. */
  private liveLog(runId: string, initial: string) {
    return new LiveLog(
      initial,
      LOG_CAP,
      (log) => this.update(runId, { log }),
      this.config.liveLogMs ?? 1000,
    );
  }

  private async step(
    session: SandboxSession,
    args: string[],
    timeoutMs: number,
    note: (t: string) => void,
    stream?: (t: string) => void,
  ): Promise<Record<string, unknown>> {
    if (stream) note(`$ agent-runner ${args.join(" ")}`);
    const r: ExecResult = await session.exec(["node", "/opt/aiem/agent-runner.mjs", ...args], {
      timeoutMs,
      outputBytes: 512 * 1024,
      onOutput: stream,
    });
    if (!stream) note(tail(`$ agent-runner ${args.join(" ")}\n${r.stdout}${r.stderr}`, 30_000));
    if (r.timedOut)
      throw new RunFailure(
        `${args[0]} timed out after ${Math.round(timeoutMs / 60000)} min`,
        "timed_out",
      );
    return resultLine(r.stdout) ?? { status: "error", message: tail(r.stderr || r.stdout, 500) };
  }

  /** Model for this run: the allocation recorded when the run was queued. */
  private async allocation(run: TicketRunRow) {
    const refs = run.model.split(",");
    const model = await this.models.getModel(refs[0]!);
    if (!model) throw new RunFailure(`model ${refs[0]} is not in the registry`);
    return {
      ref: modelRef(model),
      modelId: model.modelId,
      models: refs,
      effort: (["low", "medium", "high", "max"].includes(run.effort ?? "")
        ? run.effort
        : undefined) as "low" | "medium" | "high" | "max" | undefined,
    };
  }

  private async costOf(runId: string): Promise<number> {
    const [row] = await this.db
      .select({ usd: sql<number>`coalesce(sum(${modelInvocations.costUsd}), 0)::float8` })
      .from(modelInvocations)
      .where(eq(modelInvocations.runId, runId));
    return Number(row?.usd ?? 0);
  }

  private async finish(
    run: TicketRunRow,
    status: TicketRunRow["status"],
    ticketStatus: "review_pending" | "ready",
    values: Partial<typeof ticketRuns.$inferInsert>,
  ) {
    await this.db.transaction(async (tx) => {
      await tx
        .update(ticketRuns)
        .set({ ...values, status, completedAt: sql`now()` })
        .where(eq(ticketRuns.id, run.id));
      await tx
        .update(tickets)
        .set({ status: ticketStatus })
        .where(and(eq(tickets.id, run.ticketId), eq(tickets.status, "in_progress")));
      await this.audit.append(tx, {
        orgId: run.orgId,
        actor: { type: "agent_run", id: run.id },
        action: status === "pr_opened" ? "ticket_run.pr_opened" : "ticket_run.failed",
        subject: { type: "ticket", id: run.ticketId },
        payload: {
          status,
          branch: run.branch,
          mode: run.mode,
          ...(values.prUrl ? { prUrl: values.prUrl } : {}),
          ...(values.error ? { error: values.error } : {}),
        },
      });
    });
    if (status === "failed" || status === "timed_out") {
      const [ticket] = await this.db
        .select({ key: tickets.key, title: tickets.title })
        .from(tickets)
        .where(eq(tickets.id, run.ticketId));
      await this.notifications.notify({
        orgId: run.orgId,
        kind: "run_failed",
        title: `Run ${status === "timed_out" ? "timed out" : "failed"}: ${ticket?.key}: ${ticket?.title}`,
        body: `Attempt ${run.attempt}: ${values.error ?? status}. The ticket is ready to run again.`,
        link: `/orgs/${run.orgId}/ticket-runs/${run.id}`,
        subject: { type: "ticket_run", id: run.id },
      });
    }
  }
}

/** Reads files of the cloned repository in a sandbox (undefined when absent). */
function repoReader(session: SandboxSession) {
  return async (path: string) =>
    (await session.readFiles(`repo/${path}`)).get(`repo/${path}`)?.toString("utf8");
}
