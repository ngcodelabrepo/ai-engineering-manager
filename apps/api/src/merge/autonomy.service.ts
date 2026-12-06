import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { evalScores } from "../eval/eval.schema.js";
import type { TicketRunRow } from "../execution/execution.schema.js";
import { modelInvocations } from "../gateway/gateway.schema.js";
import { tickets } from "../planning/planning.schema.js";
import { projects } from "../projects/projects.schema.js";
import { reviewComments, reviews } from "../review/review.schema.js";
import { RiskService } from "../review/risk.service.js";
import { decideAutonomy, validateAutonomySettings, type AutonomyVerdict } from "./autonomy.js";
import { autonomyPolicies, mergeRequests, type MergeRequestRow } from "./merge.schema.js";

const DEFAULTS = {
  enabled: false,
  paused: false,
  dailyLimit: 3,
  minEvalScore: 0.8,
  evalMaxAgeDays: 14,
};
const DAY_MS = 86_400_000;

/**
 * Autonomous mode (MB-8): settings, the kill switch, and the decision for one merge request.
 * Off unless the owner turns it on with MFA. Even when it approves, the merge goes through the
 * normal path (gates re-checked, exact commit, GitHub's branch protection).
 */
@Injectable()
export class AutonomyService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RiskService) private readonly risk: RiskService,
  ) {}

  private async row(projectId: string) {
    const [row] = await this.db
      .select()
      .from(autonomyPolicies)
      .where(eq(autonomyPolicies.projectId, projectId));
    return row ?? null;
  }

  /** The project's settings, and how many automatic merges happened in the last 24 hours. */
  async view(orgId: string, projectId: string) {
    const row = await this.row(projectId);
    const recent = await this.db
      .select({
        id: mergeRequests.id,
        ticketRunId: mergeRequests.ticketRunId,
        prNumber: mergeRequests.prNumber,
        status: mergeRequests.status,
        decidedAt: mergeRequests.decidedAt,
        key: tickets.key,
        title: tickets.title,
      })
      .from(mergeRequests)
      .innerJoin(tickets, eq(tickets.id, mergeRequests.ticketId))
      .where(
        and(
          eq(mergeRequests.orgId, orgId),
          eq(mergeRequests.projectId, projectId),
          eq(mergeRequests.auto, true),
        ),
      )
      .orderBy(desc(mergeRequests.decidedAt))
      .limit(20);
    const since = Date.now() - DAY_MS;
    return {
      enabled: row?.enabled ?? DEFAULTS.enabled,
      paused: row?.paused ?? DEFAULTS.paused,
      pauseReason: row?.pauseReason ?? null,
      pausedAt: row?.pausedAt ?? null,
      dailyLimit: row?.dailyLimit ?? DEFAULTS.dailyLimit,
      minEvalScore: row?.minEvalScore ?? DEFAULTS.minEvalScore,
      evalMaxAgeDays: row?.evalMaxAgeDays ?? DEFAULTS.evalMaxAgeDays,
      enabledAt: row?.enabledAt ?? null,
      autoMergesLast24h: recent.filter(
        (r) =>
          r.decidedAt && r.decidedAt.getTime() > since && ["approved", "merged"].includes(r.status),
      ).length,
      recent,
    };
  }

  /** Turns the mode on or off and sets its limits (owner, MFA: enforced by the controller). */
  async configure(
    orgId: string,
    projectId: string,
    userId: string,
    input: {
      enabled: unknown;
      dailyLimit: unknown;
      minEvalScore: unknown;
      evalMaxAgeDays: unknown;
    },
  ) {
    if (typeof input.enabled !== "boolean") {
      throw new BadRequestException({ code: "invalid", message: "enabled must be true or false" });
    }
    let settings;
    try {
      settings = validateAutonomySettings(input);
    } catch (err) {
      throw new BadRequestException({ code: "invalid", message: (err as Error).message });
    }
    const enabled = input.enabled;
    const before = await this.row(projectId);
    await this.db.transaction(async (tx) => {
      const turningOn = enabled && !before?.enabled;
      const values = {
        ...settings,
        enabled,
        // Turning it on starts unpaused; settings changes keep a pause in place.
        ...(turningOn ? { paused: false, pauseReason: null, pausedBy: null, pausedAt: null } : {}),
        ...(turningOn ? { enabledBy: userId, enabledAt: new Date() } : {}),
        updatedBy: userId,
        updatedAt: new Date(),
      };
      await tx
        .insert(autonomyPolicies)
        .values({ projectId, orgId, ...values })
        .onConflictDoUpdate({ target: autonomyPolicies.projectId, set: values });
      // The project's autonomy mode follows this switch (and only this switch).
      await tx
        .update(projects)
        .set({ autonomyMode: enabled ? "autonomous" : "supervised" })
        .where(and(eq(projects.id, projectId), eq(projects.orgId, orgId)));
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "autonomy.changed",
        subject: { type: "project", id: projectId },
        payload: { enabled, ...settings, was: before ? { enabled: before.enabled } : null },
      });
    });
    return this.view(orgId, projectId);
  }

  /** The kill switch for one project. */
  async pause(orgId: string, projectId: string, userId: string, reason: string) {
    const row = await this.row(projectId);
    if (!row?.enabled) {
      throw new BadRequestException({ code: "not_enabled", message: "Autonomous mode is not on." });
    }
    await this.setPaused(orgId, [projectId], userId, reason);
    return this.view(orgId, projectId);
  }

  /** The kill switch for every project of the organisation. */
  async pauseAll(orgId: string, userId: string, reason: string) {
    const live = await this.db
      .select({ projectId: autonomyPolicies.projectId })
      .from(autonomyPolicies)
      .where(
        and(
          eq(autonomyPolicies.orgId, orgId),
          eq(autonomyPolicies.enabled, true),
          eq(autonomyPolicies.paused, false),
        ),
      );
    await this.setPaused(
      orgId,
      live.map((l) => l.projectId),
      userId,
      reason,
    );
    return { paused: live.length };
  }

  private async setPaused(orgId: string, projectIds: string[], userId: string, reason: string) {
    if (!projectIds.length) return;
    const why = reason.trim().slice(0, 300) || null;
    await this.db.transaction(async (tx) => {
      await tx
        .update(autonomyPolicies)
        .set({ paused: true, pauseReason: why, pausedBy: userId, pausedAt: new Date() })
        .where(
          and(eq(autonomyPolicies.orgId, orgId), inArray(autonomyPolicies.projectId, projectIds)),
        );
      for (const projectId of projectIds) {
        await this.audit.append(tx, {
          orgId,
          actor: { type: "user", id: userId },
          action: "autonomy.paused",
          subject: { type: "project", id: projectId },
          payload: { reason: why },
        });
      }
    });
  }

  /** Resuming lets the platform merge on its own again: the owner's call (MFA). */
  async resume(orgId: string, projectId: string, userId: string) {
    const row = await this.row(projectId);
    if (!row?.enabled) {
      throw new BadRequestException({ code: "not_enabled", message: "Autonomous mode is not on." });
    }
    await this.db.transaction(async (tx) => {
      await tx
        .update(autonomyPolicies)
        .set({
          paused: false,
          pauseReason: null,
          pausedBy: null,
          pausedAt: null,
          updatedBy: userId,
        })
        .where(eq(autonomyPolicies.projectId, projectId));
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "autonomy.resumed",
        subject: { type: "project", id: projectId },
        payload: {},
      });
    });
    return this.view(orgId, projectId);
  }

  /**
   * Decides a just-opened merge request. Null when autonomous mode is off for the project (a
   * person decides, as always). On "merge", the request is marked approved by autonomous mode,
   * inside a transaction that holds the project's policy row so the daily limit cannot be
   * overrun by two runs at once.
   */
  async consider(run: TicketRunRow, request: MergeRequestRow): Promise<AutonomyVerdict | null> {
    const policy = await this.row(run.projectId);
    if (!policy?.enabled) return null;

    // Facts first (outside the transaction).
    const [ticket] = await this.db
      .select({ role: tickets.assignedRole })
      .from(tickets)
      .where(eq(tickets.id, run.ticketId));
    const [latestReview] = await this.db
      .select()
      .from(reviews)
      .where(eq(reviews.ticketRunId, run.id))
      .orderBy(desc(reviews.round))
      .limit(1);
    const reviewIds = (
      await this.db.select({ id: reviews.id }).from(reviews).where(eq(reviews.ticketRunId, run.id))
    ).map((r) => r.id);
    const waived = reviewIds.length
      ? ((
          await this.db
            .select({ n: sql<number>`count(*)::int` })
            .from(reviewComments)
            .where(
              and(
                inArray(reviewComments.reviewId, reviewIds),
                eq(reviewComments.resolution, "waived"),
              ),
            )
        )[0]?.n ?? 0)
      : 0;
    const risk = await this.risk.assess(run).catch(() => null);
    const model = await this.implementerModel(run);
    const role = ticket?.role ?? "unknown";
    const [score] = await this.db
      .select({ score: evalScores.score, at: evalScores.createdAt })
      .from(evalScores)
      .where(
        and(
          eq(evalScores.orgId, run.orgId),
          eq(evalScores.role, role),
          eq(evalScores.model, model),
          // Scripted runs check the pipeline, not a model: they never count here.
          eq(evalScores.mode, "agent"),
        ),
      )
      .orderBy(desc(evalScores.createdAt))
      .limit(1);

    return this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(autonomyPolicies)
        .where(eq(autonomyPolicies.projectId, run.projectId))
        .for("update");
      if (!locked?.enabled) return null;
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(mergeRequests)
        .where(
          and(
            eq(mergeRequests.projectId, run.projectId),
            eq(mergeRequests.auto, true),
            inArray(mergeRequests.status, ["approved", "merged"]),
            gt(mergeRequests.decidedAt, new Date(Date.now() - DAY_MS)),
          ),
        );
      const verdict = decideAutonomy({
        paused: locked.paused,
        pauseReason: locked.pauseReason,
        gatesReady: true, // only ready runs get a merge request
        humanApprovalRequired: latestReview?.humanApprovalRequired ?? false,
        waivedComments: Number(waived),
        risk: risk?.headSha === run.headSha ? risk.level : null,
        role,
        model,
        evaluation: score ? { score: score.score, at: score.at } : null,
        minEvalScore: locked.minEvalScore,
        evalMaxAgeDays: locked.evalMaxAgeDays,
        autoMergesLast24h: Number(count?.n ?? 0),
        dailyLimit: locked.dailyLimit,
        now: new Date(),
      });
      if (verdict.merge) {
        await tx
          .update(mergeRequests)
          .set({
            status: "approved",
            auto: true,
            decidedAt: sql`now()`,
            note: `Autonomous mode: risk low, every gate green, ${role} on ${model} scored ${Math.round(score!.score * 100)}%.`,
          })
          .where(and(eq(mergeRequests.id, request.id), eq(mergeRequests.status, "pending")));
        await this.audit.append(tx, {
          orgId: run.orgId,
          actor: { type: "system", id: "autonomy" },
          action: "merge.auto_approved",
          subject: { type: "ticket_run", id: run.id },
          payload: {
            requestId: request.id,
            headSha: request.headSha,
            risk: "low",
            role,
            model,
            evalScore: score!.score,
            autoMergesLast24h: Number(count?.n ?? 0) + 1,
            dailyLimit: locked.dailyLimit,
          },
        });
      } else {
        await tx
          .update(mergeRequests)
          .set({ autoSkipped: verdict.reasons.join("; ").slice(0, 2000) })
          .where(eq(mergeRequests.id, request.id));
      }
      return verdict;
    });
  }

  /** The model that did the implementation: the most used one, else the allocated primary. */
  private async implementerModel(run: TicketRunRow) {
    const [used] = await this.db
      .select({ model: modelInvocations.model })
      .from(modelInvocations)
      .where(eq(modelInvocations.runId, run.id))
      .groupBy(modelInvocations.model)
      .orderBy(desc(sql`count(*)`))
      .limit(1);
    return used?.model ?? run.model.split(",")[0]!;
  }
}
