import { implementerFor } from "../execution/implementers.js";
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
} from "@nestjs/common";
import { RiskService } from "./risk.service.js";
import type { RiskAssessmentRow } from "./review.schema.js";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { AgentsService } from "../agents/agents.service.js";
import type { REVIEW_CATEGORIES } from "../agents/roles/code-reviewer.js";
import { decisions } from "../architecture/architecture.schema.js";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { ticketRuns, type TicketRunRow } from "../execution/execution.schema.js";
import type { CheckRun } from "../github/app-client.js";
import { CiWorkflowService } from "../github/ci-workflow.service.js";
import { FLUTTER_CHECKS } from "../github/flutter-ci-workflow.js";
import { GitHubService } from "../github/github.service.js";
import { allocationDecisions } from "../models/models.schema.js";
import { tickets } from "../planning/planning.schema.js";
import {
  ciGates,
  commentableLines,
  DEFAULT_POLICY,
  diffForReview,
  normaliseOutcome,
  normalisePolicy,
  readiness,
  reviewGate,
  analysisGate,
  buildGate,
  qaGate,
  qaIntegrationGate,
  testsGate,
  type Gate,
  type GatePolicy,
  type Outcome,
  type Severity,
} from "./gates.js";
import {
  gatePolicies,
  gateResults,
  reviewComments,
  reviews,
  type ReviewRow,
} from "./review.schema.js";

/** Commit status context branch protection can require. */
export const STATUS_CONTEXT = "aiem/quality-gates";

interface ReviewerOutput {
  outcome: Outcome;
  summary: string;
  comments: {
    severity: Severity;
    category: (typeof REVIEW_CATEGORIES)[number];
    path: string;
    line: number;
    body: string;
    suggestion: string;
  }[];
}

/**
 * Independent review and quality gates (spec 10.2-10.5, 12.3). The reviewer is a different agent
 * role, allocated one tier above the tier the implementation ran at. Gates are recomputed from
 * the facts (platform test run, CI check runs, the latest review and its unresolved comments)
 * and published as a commit status so branch protection can enforce them too.
 */
@Injectable()
export class ReviewService implements OnModuleInit {
  private readonly log = new Logger("Review");
  /** Told after every gate refresh (the merge service raises approval requests). */
  private readonly readinessListeners: Array<
    (run: TicketRunRow, r: { ready: boolean; state: string }) => Promise<void>
  > = [];

  onReadiness(
    listener: (run: TicketRunRow, r: { ready: boolean; state: string }) => Promise<void>,
  ) {
    this.readinessListeners.push(listener);
  }

  /** Settles when the latest background review finishes (tests await it). */
  last: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AgentsService) private readonly agents: AgentsService,
    @Inject(GitHubService) private readonly github: GitHubService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RiskService) private readonly risk: RiskService,
    @Inject(CiWorkflowService) private readonly ciWorkflow: CiWorkflowService,
  ) {}

  onModuleInit() {
    // CI finished on a commit: refresh the gates of every run whose head is that commit.
    this.github.onWebhook(async (event, payload) => {
      if (!["check_run", "check_suite", "status"].includes(event)) return;
      const sha =
        (payload.check_run as { head_sha?: string } | undefined)?.head_sha ??
        (payload.check_suite as { head_sha?: string } | undefined)?.head_sha ??
        (payload.sha as string | undefined);
      if (!sha) return;
      const runs = await this.db.select().from(ticketRuns).where(eq(ticketRuns.headSha, sha));
      for (const run of runs) await this.refreshGates(run);
    });
  }

  private async run(orgId: string, runId: string): Promise<TicketRunRow> {
    const [run] = await this.db
      .select()
      .from(ticketRuns)
      .where(and(eq(ticketRuns.orgId, orgId), eq(ticketRuns.id, runId)));
    if (!run) throw new NotFoundException("ticket run not found");
    return run;
  }

  async policy(projectId: string): Promise<GatePolicy> {
    const [row] = await this.db
      .select()
      .from(gatePolicies)
      .where(eq(gatePolicies.projectId, projectId));
    return row
      ? normalisePolicy({
          blockingSeverities: row.blockingSeverities as Severity[],
          ciChecks: row.ciChecks as GatePolicy["ciChecks"],
          ignoredChecks: row.ignoredChecks,
          maxFixCycles: row.maxFixCycles,
          qa: row.qa as GatePolicy["qa"],
          analysis: row.analysis as GatePolicy["analysis"],
          build: row.build as GatePolicy["build"],
        })
      : DEFAULT_POLICY;
  }

  async setPolicy(orgId: string, projectId: string, userId: string, input: Partial<GatePolicy>) {
    const policy = normalisePolicy(input);
    await this.db.transaction(async (tx) => {
      await tx
        .insert(gatePolicies)
        .values({ projectId, orgId, ...policy, updatedBy: userId })
        .onConflictDoUpdate({
          target: gatePolicies.projectId,
          set: { ...policy, updatedBy: userId, updatedAt: sql`now()` },
        });
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "quality_gates.changed",
        subject: { type: "project", id: projectId },
        payload: { ...policy },
      });
    });
    return policy;
  }

  /** Starts a review round in the background; returns the review row. */
  async request(orgId: string, runId: string, requestedBy: string | null): Promise<ReviewRow> {
    const run = await this.run(orgId, runId);
    if (run.status !== "pr_opened" || !run.prNumber || !run.headSha) {
      throw new ConflictException({
        code: "no_pull_request",
        message: "Only runs with an open pull request are reviewed.",
      });
    }
    const [impl] = run.allocationId
      ? await this.db
          .select()
          .from(allocationDecisions)
          .where(eq(allocationDecisions.id, run.allocationId))
      : [];
    if (!impl)
      throw new ConflictException({
        code: "no_allocation",
        message: "The run has no recorded allocation.",
      });

    const review = await this.db.transaction(async (tx) => {
      const [busy] = await tx
        .select({ id: reviews.id })
        .from(reviews)
        .where(and(eq(reviews.ticketRunId, run.id), eq(reviews.status, "running")));
      if (busy) throw new ConflictException({ code: "already_running", reviewId: busy.id });
      const [n] = await tx
        .select({ v: sql<number>`coalesce(max(${reviews.round}), 0)::int` })
        .from(reviews)
        .where(eq(reviews.ticketRunId, run.id));
      const [row] = await tx
        .insert(reviews)
        .values({
          orgId,
          projectId: run.projectId,
          ticketRunId: run.id,
          ticketId: run.ticketId,
          round: (n?.v ?? 0) + 1,
          headSha: run.headSha!,
          reviewerRole: "code_reviewer",
          implementerModel: impl.model,
          implementerTier: impl.tier,
          requestedBy,
        })
        .returning();
      await this.audit.append(tx, {
        orgId,
        actor: requestedBy ? { type: "user", id: requestedBy } : { type: "system", id: "review" },
        action: "review.requested",
        subject: { type: "ticket_run", id: run.id },
        payload: { reviewId: row!.id, round: row!.round, implementerTier: impl.tier },
      });
      return row!;
    });
    await this.refreshGates(run);
    this.last = this.perform(run, review, impl.tier).catch((err: unknown) =>
      this.log.error(`review ${review.id} crashed: ${String(err)}`),
    );
    return review;
  }

  /** Runs the reviewer agent and records its findings. */
  private async perform(run: TicketRunRow, review: ReviewRow, implementerTier: number) {
    try {
      const [ticket] = await this.db.select().from(tickets).where(eq(tickets.id, run.ticketId));
      const repo = await this.github.repoRef(run.orgId, run.projectId);
      if (!repo) throw new Error("the project has no usable repository");
      const files = await this.github.client.pullRequestFiles(repo, run.prNumber!);
      const diff = diffForReview(files);
      const architecture = await this.db
        .select({ category: decisions.category, technology: decisions.selected })
        .from(decisions)
        .where(eq(decisions.versionId, ticket!.architectureVersionId));
      const policy = await this.policy(run.projectId);
      // MC-5: language-aware review: the implementer configuration's review points.
      const language = await this.github.languageProfile(run.orgId, run.projectId);
      const implementer = implementerFor(language.language);

      const { run: agentRun, done } = await this.agents.start(
        "code_reviewer",
        {
          ticket: {
            key: ticket!.key,
            title: ticket!.title,
            description: ticket!.description,
            acceptanceCriteria: ticket!.acceptanceCriteria,
            technicalContext: ticket!.technicalContext,
          },
          lockedArchitecture: architecture,
          language: language.label,
          languageGuidance: implementer.reviewGuidance,
          pullRequest: { number: run.prNumber, branch: run.branch, base: repo.defaultBranch },
          platformTestRun: {
            command: run.testCommand,
            exitCode: run.testExitCode,
            output: run.testOutput?.slice(-4000),
          },
          diff: diff.text,
          diffTruncated: diff.truncated,
        },
        {
          orgId: run.orgId,
          projectId: run.projectId,
          ticketId: run.ticketId,
          userId: review.requestedBy ?? undefined,
          idempotencyKey: `review:${review.id}`,
          // The reviewer is allocated above the implementer (allocation rules, spec 7).
          allocation: {
            implementerTier: implementerTier as 1 | 2 | 3 | 4,
            complexity: ticket!.complexity,
          },
        },
      );
      await this.db
        .update(reviews)
        .set({ agentRunId: agentRun.id })
        .where(eq(reviews.id, review.id));
      const finished = await done;
      const [alloc] = finished.allocationId
        ? await this.db
            .select()
            .from(allocationDecisions)
            .where(eq(allocationDecisions.id, finished.allocationId))
        : [];
      if (finished.status !== "succeeded" || !finished.output) {
        throw new Error(`reviewer agent: ${finished.error ?? finished.status}`);
      }
      const out = finished.output as unknown as ReviewerOutput;
      const outcome = normaliseOutcome(
        out.outcome,
        out.comments.map((c) => c.severity),
        policy.blockingSeverities,
      );

      await this.db.transaction(async (tx) => {
        if (out.comments.length) {
          await tx.insert(reviewComments).values(
            out.comments.slice(0, 100).map((c, i) => ({
              reviewId: review.id,
              position: i + 1,
              severity: c.severity,
              category: c.category,
              path: c.path.trim(),
              line: Math.max(0, Math.trunc(c.line)),
              body: c.body.slice(0, 4000),
              suggestion: (c.suggestion ?? "").slice(0, 4000),
            })),
          );
        }
        await tx
          .update(reviews)
          .set({
            status: "completed",
            outcome,
            summary: out.summary.slice(0, 4000),
            reviewerModel: finished.model,
            reviewerTier: alloc?.tier ?? null,
            humanApprovalRequired: alloc?.humanApprovalRequired ?? false,
            completedAt: sql`now()`,
          })
          .where(eq(reviews.id, review.id));
        const approved = outcome === "approved" || outcome === "approved_with_suggestions";
        await tx
          .update(tickets)
          .set({ status: approved ? "approved" : "changes_requested" })
          .where(
            and(
              eq(tickets.id, run.ticketId),
              inArray(tickets.status, ["review_pending", "approved", "changes_requested"]),
            ),
          );
        await this.audit.append(tx, {
          orgId: run.orgId,
          actor: { type: "agent_run", id: agentRun.id },
          action: "review.completed",
          subject: { type: "ticket_run", id: run.id },
          payload: {
            reviewId: review.id,
            round: review.round,
            outcome,
            reviewerTier: alloc?.tier,
            implementerTier,
            comments: out.comments.length,
          },
        });
      });
      await this.postToGitHub(run, review.id, outcome, out, files);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.db
        .update(reviews)
        .set({ status: "failed", error: message.slice(0, 2000), completedAt: sql`now()` })
        .where(eq(reviews.id, review.id));
    }
    await this.refreshGates(run);
  }

  /** Posts the review on the pull request; inline where GitHub accepts the line. */
  private async postToGitHub(
    run: TicketRunRow,
    reviewId: string,
    outcome: Outcome,
    out: ReviewerOutput,
    files: { path: string; patch?: string }[],
  ) {
    const repo = await this.github.repoRef(run.orgId, run.projectId);
    if (!repo) return;
    const lines = new Map(files.map((f) => [f.path, commentableLines(f.patch)]));
    const text = (c: ReviewerOutput["comments"][number]) =>
      `**${c.severity}** · ${c.category.replaceAll("_", " ")}\n\n${c.body}${c.suggestion ? `\n\n\`\`\`suggestion\n${c.suggestion}\n\`\`\`` : ""}`;
    const inline = out.comments.filter((c) => c.line > 0 && lines.get(c.path)?.has(c.line));
    const general = out.comments.filter((c) => !inline.includes(c));
    const body = [
      `### Independent review: ${outcome.replaceAll("_", " ")}`,
      "",
      out.summary,
      ...(general.length
        ? [
            "",
            ...general.map(
              (c) =>
                `- ${c.path ? `\`${c.path}${c.line ? `:${c.line}` : ""}\` ` : ""}${text(c).replaceAll("\n\n", " — ")}`,
            ),
          ]
        : []),
      "",
      "_Merging is decided by the platform's quality gates (status `aiem/quality-gates`)._",
    ].join("\n");
    try {
      const posted = await this.github.client.createReview(repo, run.prNumber!, {
        commitId: run.headSha!,
        body,
        comments: inline.map((c) => ({ path: c.path, line: c.line, body: text(c) })),
      });
      await this.db
        .update(reviews)
        .set({ githubReviewId: posted.id })
        .where(eq(reviews.id, reviewId));
    } catch (err) {
      this.log.warn(`could not post review ${reviewId} on GitHub: ${String(err)}`);
    }
  }

  /** Recomputes and stores every gate; publishes the commit status. */
  async refreshGates(run: TicketRunRow) {
    const policy = await this.policy(run.projectId);
    const gates: Gate[] = [
      testsGate(run.testExitCode, run.testCommand),
      qaGate(run, policy),
      analysisGate(run, policy),
      buildGate(run, policy),
    ];

    const repo = await this.github.repoRef(run.orgId, run.projectId);
    let checkRuns: CheckRun[] | { error: string } | null = null;
    if (repo && run.headSha) {
      try {
        const checks = await this.github.client.checkRuns(repo, run.headSha);
        checkRuns = checks;
        const expected = await this.ciWorkflow.expectedChecks(
          run.orgId,
          run.projectId,
          repo,
          run.headSha,
        );
        gates.push(...ciGates(checks, policy, expected));
      } catch (err) {
        checkRuns = { error: err instanceof Error ? err.message : String(err) };
        gates.push(...ciGates(checkRuns, policy));
      }
    }
    // MD-4: QA's integration tests, by the emulator check that runs them.
    const integration = qaIntegrationGate(run, checkRuns, policy, FLUTTER_CHECKS.android);
    if (integration) gates.push(integration);

    const [latest] = await this.db
      .select()
      .from(reviews)
      .where(eq(reviews.ticketRunId, run.id))
      .orderBy(desc(reviews.round))
      .limit(1);
    let facts = null;
    if (latest) {
      const open = await this.db
        .select({ severity: reviewComments.severity })
        .from(reviewComments)
        .where(and(eq(reviewComments.reviewId, latest.id), isNull(reviewComments.resolvedAt)));
      facts = {
        status: latest.status,
        outcome: latest.outcome,
        round: latest.round,
        unresolved: open.map((o) => o.severity),
        humanApprovalRequired: latest.humanApprovalRequired,
        // An approval is for the commit that was reviewed, never for later commits.
        stale: latest.headSha !== run.headSha,
      };
    }
    gates.push(reviewGate(facts, policy));

    await this.db.transaction(async (tx) => {
      await tx.delete(gateResults).where(eq(gateResults.ticketRunId, run.id));
      await tx.insert(gateResults).values(
        gates.map((g) => ({
          ticketRunId: run.id,
          key: g.key,
          label: g.label,
          status: g.status,
          critical: g.critical,
          source: g.source,
          summary: g.summary.slice(0, 1000),
          detailsUrl: g.detailsUrl ?? null,
          headSha: run.headSha ?? "",
        })),
      );
    });
    const r = readiness(gates);
    // MB-7: the change's risk at this commit (best effort: never blocks the gates).
    const risk = await this.risk.assess(run).catch((err: unknown) => {
      this.log.warn(`risk not assessed for run ${run.id}: ${String(err)}`);
      return null;
    });
    if (repo && run.headSha) {
      await this.github.client
        .setCommitStatus(repo, run.headSha, {
          state: r.state,
          context: STATUS_CONTEXT,
          description: r.ready ? "All quality gates passed" : (r.blockers[0] ?? "Waiting"),
        })
        .catch((err: unknown) =>
          this.log.warn(`commit status not set (grant "Commit statuses: write"?): ${String(err)}`),
        );
    }
    for (const l of this.readinessListeners) {
      await l(run, r).catch((err: unknown) => this.log.warn(`readiness listener: ${String(err)}`));
    }
    return {
      gates,
      ...r,
      humanApprovalRequired: facts?.humanApprovalRequired ?? false,
      risk: risk ? riskView(risk) : null,
    };
  }

  /**
   * MB-7: the run's change risk. An open pull request is assessed at its current commit (and
   * rules); a closed or merged one shows its last assessment.
   */
  async runRisk(orgId: string, runId: string) {
    const run = await this.run(orgId, runId);
    const row =
      run.status === "pr_opened" ? await this.risk.assess(run) : await this.risk.latest(run.id);
    return row ? riskView(row) : null;
  }

  /** Can this run's pull request merge? (MA-13 merges only when ready.) */
  async mergeReadiness(orgId: string, runId: string) {
    const run = await this.run(orgId, runId);
    if (run.status !== "pr_opened") {
      return {
        ready: false,
        state: "failure" as const,
        blockers: ["No open pull request"],
        gates: [],
        humanApprovalRequired: false,
        risk: null,
      };
    }
    return this.refreshGates(run);
  }

  async list(orgId: string, runId: string) {
    await this.run(orgId, runId);
    const rows = await this.db
      .select()
      .from(reviews)
      .where(eq(reviews.ticketRunId, runId))
      .orderBy(desc(reviews.round));
    const comments = rows.length
      ? await this.db
          .select()
          .from(reviewComments)
          .where(
            inArray(
              reviewComments.reviewId,
              rows.map((r) => r.id),
            ),
          )
          .orderBy(asc(reviewComments.position))
      : [];
    const gates = await this.db
      .select()
      .from(gateResults)
      .where(eq(gateResults.ticketRunId, runId));
    return {
      reviews: rows.map((r) => ({ ...r, comments: comments.filter((c) => c.reviewId === r.id) })),
      gates,
    };
  }

  /**
   * Closes a comment. Fixing (resolve) is for non-blocking comments; a blocking comment can only
   * be waived by someone allowed to approve merges (the controller checks the permission).
   */
  async closeComment(
    orgId: string,
    commentId: string,
    userId: string,
    how: "resolved" | "waived",
    note: string,
  ) {
    const [row] = await this.db
      .select({ c: reviewComments, r: reviews })
      .from(reviewComments)
      .innerJoin(reviews, eq(reviews.id, reviewComments.reviewId))
      .where(and(eq(reviews.orgId, orgId), eq(reviewComments.id, commentId)));
    if (!row) throw new NotFoundException("comment not found");
    if (row.c.resolvedAt)
      throw new ConflictException({ code: "already_closed", message: "Already closed." });
    const policy = await this.policy(row.r.projectId);
    const blocking = policy.blockingSeverities.includes(row.c.severity);
    if (blocking && how === "resolved") {
      throw new ForbiddenException({
        code: "waiver_required",
        message: `A ${row.c.severity} comment blocks merging: an approver must waive it, or a new review must clear it.`,
      });
    }
    if (how === "waived" && !note.trim()) {
      throw new ConflictException({
        code: "note_required",
        message: "Say why the comment is waived.",
      });
    }
    await this.db.transaction(async (tx) => {
      await tx
        .update(reviewComments)
        .set({
          resolvedBy: userId,
          resolvedAt: sql`now()`,
          resolution: how,
          resolutionNote: note.trim().slice(0, 2000) || null,
        })
        .where(eq(reviewComments.id, commentId));
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: how === "waived" ? "review.comment_waived" : "review.comment_resolved",
        subject: { type: "review_comment", id: commentId },
        payload: { reviewId: row.r.id, severity: row.c.severity, note: note.trim().slice(0, 500) },
      });
    });
    const run = await this.run(orgId, row.r.ticketRunId);
    return this.refreshGates(run);
  }

  /**
   * What still blocks this run: the latest review, its unresolved blocking comments, and the
   * failed critical CI checks (refreshed now). Input for the fix loop.
   */
  async openFindings(run: TicketRunRow) {
    const policy = await this.policy(run.projectId);
    const state = await this.refreshGates(run);
    const [latest] = await this.db
      .select()
      .from(reviews)
      .where(eq(reviews.ticketRunId, run.id))
      .orderBy(desc(reviews.round))
      .limit(1);
    const comments = latest
      ? (
          await this.db
            .select()
            .from(reviewComments)
            .where(and(eq(reviewComments.reviewId, latest.id), isNull(reviewComments.resolvedAt)))
            .orderBy(asc(reviewComments.position))
        ).filter((c) => policy.blockingSeverities.includes(c.severity))
      : [];
    const failedChecks = state.gates.filter(
      (g) => g.source === "github_checks" && g.critical && g.status === "failed",
    );
    return { policy, ready: state.ready, review: latest ?? null, comments, failedChecks };
  }
}

/** What the API shows of a risk assessment. */
export function riskView(r: RiskAssessmentRow) {
  return {
    level: r.level,
    reasons: r.reasons,
    files: r.files,
    linesChanged: r.linesChanged,
    note: r.note,
    headSha: r.headSha,
    assessedAt: r.createdAt,
  };
}
