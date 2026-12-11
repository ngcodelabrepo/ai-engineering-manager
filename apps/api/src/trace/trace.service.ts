import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { auditEvents } from "../audit/audit.schema.js";
import { DB, type Db } from "../db/client.js";
import { users } from "../db/schema.js";
import {
  ACTIVE_RUN_STATUSES,
  fixCycles,
  ticketRuns,
  type TicketRunRow,
} from "../execution/execution.schema.js";
import { modelInvocations } from "../gateway/gateway.schema.js";
import type { PullRequestCommit } from "../github/app-client.js";
import { qaRunId } from "../execution/steps.js";
import { GitHubService } from "../github/github.service.js";
import { mergeRequests } from "../merge/merge.schema.js";
import { plans, tickets } from "../planning/planning.schema.js";
import { reviewComments, reviews, riskAssessments } from "../review/review.schema.js";
import { riskView } from "../review/review.service.js";

const ACTIVE = new Set<string>(ACTIVE_RUN_STATUSES);

/**
 * Ticket trace (MA-15): everything that happened to one ticket in one place. That covers every run
 * with its branch, commits, pull request, tests, fix cycles, reviews and merge requests, plus what
 * each part cost and an ordered timeline. It reads from the modules that own the data and changes nothing.
 */
@Injectable()
export class TraceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(GitHubService) private readonly github: GitHubService,
  ) {}

  async ticket(orgId: string, ticketId: string) {
    const [row] = await this.db
      .select({ ticket: tickets, projectId: plans.projectId, planStatus: plans.status })
      .from(tickets)
      .innerJoin(plans, eq(plans.id, tickets.planId))
      .where(and(eq(plans.orgId, orgId), eq(tickets.id, ticketId)));
    if (!row) throw new NotFoundException("ticket not found");
    const { ticket, projectId } = row;

    const runs = await this.db
      .select()
      .from(ticketRuns)
      .where(and(eq(ticketRuns.orgId, orgId), eq(ticketRuns.ticketId, ticketId)))
      .orderBy(desc(ticketRuns.attempt));
    const runIds = runs.map((r) => r.id);
    const none = ["00000000-0000-0000-0000-000000000000"];
    const ids = runIds.length ? runIds : none;

    const [cycles, reviewRows, merges, risks] = await Promise.all([
      this.db
        .select()
        .from(fixCycles)
        .where(inArray(fixCycles.ticketRunId, ids))
        .orderBy(asc(fixCycles.cycle)),
      this.db
        .select()
        .from(reviews)
        .where(inArray(reviews.ticketRunId, ids))
        .orderBy(asc(reviews.round)),
      this.db
        .select()
        .from(mergeRequests)
        .where(inArray(mergeRequests.ticketRunId, ids))
        .orderBy(asc(mergeRequests.createdAt)),
      // MB-7: newest first, so the first per run is its current risk.
      this.db
        .select()
        .from(riskAssessments)
        .where(inArray(riskAssessments.ticketRunId, ids))
        .orderBy(desc(riskAssessments.createdAt)),
    ]);
    const comments = reviewRows.length
      ? await this.db
          .select()
          .from(reviewComments)
          .where(
            inArray(
              reviewComments.reviewId,
              reviewRows.map((r) => r.id),
            ),
          )
          .orderBy(asc(reviewComments.position))
      : [];

    // Costs: every model call made for this ticket, split by what it was for.
    const calls = await this.db
      .select({
        runId: modelInvocations.runId,
        model: modelInvocations.model,
        usd: sql<number>`coalesce(sum(${modelInvocations.costUsd}), 0)::float8`,
        calls: sql<number>`count(*) filter (where ${modelInvocations.status} = 'completed')::int`,
        inputTokens: sql<number>`coalesce(sum(${modelInvocations.inputTokens}), 0)::int`,
        outputTokens: sql<number>`coalesce(sum(${modelInvocations.outputTokens}), 0)::int`,
      })
      .from(modelInvocations)
      .where(and(eq(modelInvocations.orgId, orgId), eq(modelInvocations.ticketId, ticketId)))
      .groupBy(modelInvocations.runId, modelInvocations.model);
    const spent = (runIdsToSum: (string | null)[]) =>
      round(
        calls.filter((c) => runIdsToSum.includes(c.runId)).reduce((s, c) => s + Number(c.usd), 0),
      );
    const byModel = new Map<string, { model: string; usd: number; calls: number }>();
    for (const c of calls) {
      const m = byModel.get(c.model) ?? { model: c.model, usd: 0, calls: 0 };
      m.usd = round(m.usd + Number(c.usd));
      m.calls += Number(c.calls);
      byModel.set(c.model, m);
    }
    const total = round(calls.reduce((s, c) => s + Number(c.usd), 0));
    const implementation = spent(runIds);
    const qa = spent(runIds.map(qaRunId));
    const review = spent(reviewRows.map((r) => r.agentRunId));

    const repo = await this.github.repoRef(orgId, projectId);
    const commitsOf = async (run: TicketRunRow) => {
      if (!run.prNumber) return { commits: [] as PullRequestCommit[], commitsError: null };
      if (!repo) return { commits: null, commitsError: "No usable repository link." };
      try {
        return {
          commits: await this.github.client.listPullRequestCommits(repo, run.prNumber),
          commitsError: null,
        };
      } catch (err) {
        return { commits: null, commitsError: `GitHub: ${(err as Error).message}` };
      }
    };

    const runViews = await Promise.all(
      runs.map(async (run) => {
        const runReviews = reviewRows.filter((r) => r.ticketRunId === run.id);
        return {
          id: run.id,
          attempt: run.attempt,
          status: run.status,
          active: ACTIVE.has(run.status),
          mode: run.mode,
          model: run.model.split(",")[0]!,
          effort: run.effort,
          branch: run.branch,
          headSha: run.headSha,
          prNumber: run.prNumber,
          prUrl: run.prUrl,
          testCommand: run.testCommand,
          testExitCode: run.testExitCode,
          changedFiles: run.changedFiles ?? [],
          agentSummary: run.agentSummary,
          error: run.error,
          escalation: run.escalation,
          createdAt: run.createdAt,
          startedAt: run.startedAt,
          completedAt: run.completedAt,
          risk: (() => {
            const r = risks.find((x) => x.ticketRunId === run.id);
            return r ? riskView(r) : null;
          })(),
          qa: {
            status: run.qaStatus,
            exitCode: run.qaExitCode,
            files: run.qaFiles ?? [],
            summary: run.qaSummary,
            model: run.qaModel,
          },
          implementer: run.implementerRole
            ? { role: run.implementerRole, version: run.implementerRoleVersion }
            : null,
          build: {
            status: run.buildStatus,
            exitCode: run.buildExitCode,
            durationMs: run.buildDurationMs,
            summary: run.buildSummary,
          },
          analysis: {
            status: run.analysisStatus,
            command: run.analysisCommand,
            exitCode: run.analysisExitCode,
            summary: run.analysisSummary,
          },
          cost: {
            implementationUsd: spent([run.id]),
            qaUsd: spent([qaRunId(run.id)]),
            reviewUsd: spent(runReviews.map((r) => r.agentRunId)),
          },
          ...(await commitsOf(run)),
          fixCycles: cycles
            .filter((c) => c.ticketRunId === run.id)
            .map((c) => ({
              cycle: c.cycle,
              trigger: c.trigger,
              status: c.status,
              headShaBefore: c.headShaBefore,
              headShaAfter: c.headShaAfter,
              testExitCode: c.testExitCode,
              error: c.error,
              createdAt: c.createdAt,
            })),
          reviews: runReviews.map((r) => ({
            id: r.id,
            round: r.round,
            status: r.status,
            outcome: r.outcome,
            summary: r.summary,
            headSha: r.headSha,
            reviewerModel: r.reviewerModel,
            reviewerTier: r.reviewerTier,
            humanApprovalRequired: r.humanApprovalRequired,
            error: r.error,
            createdAt: r.createdAt,
            costUsd: spent([r.agentRunId]),
            comments: comments
              .filter((c) => c.reviewId === r.id)
              .map((c) => ({
                id: c.id,
                severity: c.severity,
                category: c.category,
                path: c.path,
                line: c.line,
                body: c.body,
                resolution: c.resolution,
                suggestion: c.suggestion,
              })),
          })),
          mergeRequests: merges
            .filter((m) => m.ticketRunId === run.id)
            .map((m) => ({
              id: m.id,
              status: m.status,
              headSha: m.headSha,
              note: m.note,
              error: m.error,
              mergeCommitSha: m.mergeCommitSha,
              createdAt: m.createdAt,
              decidedAt: m.decidedAt,
            })),
        };
      }),
    );

    return {
      ticket: {
        id: ticket.id,
        key: ticket.key,
        title: ticket.title,
        description: ticket.description,
        status: ticket.status,
        complexity: ticket.complexity,
        priority: ticket.priority,
        assignedRole: ticket.assignedRole,
        acceptanceCriteria: ticket.acceptanceCriteria,
        planId: ticket.planId,
        projectId,
      },
      repository: repo?.fullName ?? null,
      costs: {
        totalUsd: total,
        implementationUsd: implementation,
        reviewUsd: review,
        qaUsd: qa,
        otherUsd: round(total - implementation - review - qa),
        calls: calls.reduce((s, c) => s + Number(c.calls), 0),
        inputTokens: calls.reduce((s, c) => s + Number(c.inputTokens), 0),
        outputTokens: calls.reduce((s, c) => s + Number(c.outputTokens), 0),
        byModel: [...byModel.values()].sort((a, b) => b.usd - a.usd),
      },
      runs: runViews,
      timeline: await this.timeline(orgId, [
        ticketId,
        ...runIds,
        ...reviewRows.map((r) => r.id),
        ...merges.map((m) => m.id),
        ...comments.map((c) => c.id),
      ]),
    };
  }

  /** What happened, in order: actions only (payloads stay in the audit log, for auditors). */
  private async timeline(orgId: string, subjectIds: string[]) {
    const rows = await this.db
      .select({
        seq: auditEvents.seq,
        at: auditEvents.occurredAt,
        action: auditEvents.action,
        actorType: auditEvents.actorType,
        actorId: auditEvents.actorId,
        subjectType: auditEvents.subjectType,
      })
      .from(auditEvents)
      .where(and(eq(auditEvents.orgId, orgId), inArray(auditEvents.subjectId, subjectIds)))
      .orderBy(asc(auditEvents.seq))
      .limit(500);
    const userIds = [...new Set(rows.filter((r) => r.actorType === "user").map((r) => r.actorId))];
    const people = userIds.length
      ? await this.db
          .select({ id: users.id, name: users.name, email: users.email })
          .from(users)
          .where(inArray(users.id, userIds))
      : [];
    return rows.map((r) => {
      const person = people.find((p) => p.id === r.actorId);
      return {
        at: r.at,
        action: r.action,
        actor:
          r.actorType === "user"
            ? (person?.name ?? person?.email ?? "a person")
            : r.actorType === "agent_run"
              ? "agent"
              : "platform",
      };
    });
  }

  /** A run's log for following it live: the web polls this while the run is active. */
  async log(orgId: string, runId: string) {
    const [run] = await this.db
      .select({
        id: ticketRuns.id,
        status: ticketRuns.status,
        log: ticketRuns.log,
        ticketId: ticketRuns.ticketId,
      })
      .from(ticketRuns)
      .where(and(eq(ticketRuns.orgId, orgId), eq(ticketRuns.id, runId)));
    if (!run) throw new NotFoundException("ticket run not found");
    // Still working while a fix cycle runs, too.
    const [fixing] = await this.db
      .select({ id: fixCycles.id })
      .from(fixCycles)
      .where(and(eq(fixCycles.ticketRunId, runId), eq(fixCycles.status, "running")));
    const [reviewing] = await this.db
      .select({ id: reviews.id })
      .from(reviews)
      .where(and(eq(reviews.ticketRunId, runId), eq(reviews.status, "running")));
    return {
      id: run.id,
      status: run.status,
      active: ACTIVE.has(run.status) || Boolean(fixing) || Boolean(reviewing),
      log: run.log ?? "",
    };
  }
}

function round(n: number) {
  return Math.round(n * 1e6) / 1e6;
}
