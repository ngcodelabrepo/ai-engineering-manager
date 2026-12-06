import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
} from "@nestjs/common";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { users } from "../db/schema.js";
import { ticketRuns, type TicketRunRow } from "../execution/execution.schema.js";
import { GitHubService } from "../github/github.service.js";
import { tickets } from "../planning/planning.schema.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { AutonomyService } from "./autonomy.service.js";
import { PlanningService } from "../planning/planning.service.js";
import { reviews } from "../review/review.schema.js";
import { ReviewService } from "../review/review.service.js";
import { mergeRequests, type MergeRequestRow } from "./merge.schema.js";

/**
 * Merge Service (spec 10.5), Supervised mode: the only way agent code reaches the default
 * branch. A pull request merges only when
 * 1. every critical quality gate passed on its current head commit,
 * 2. an approver recorded an approval (MFA) for exactly that commit, and
 * 3. GitHub itself accepts the merge: its merge API applies branch protection and required
 *    checks. A refusal is recorded and shown; the platform never retries another way, never
 *    uses an admin override (the App has no administration permission) and never edits
 *    protection rules.
 */
@Injectable()
export class MergeService implements OnModuleInit {
  private readonly log = new Logger("Merge");

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(GitHubService) private readonly github: GitHubService,
    @Inject(ReviewService) private readonly review: ReviewService,
    @Inject(PlanningService) private readonly planning: PlanningService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(AutonomyService) private readonly autonomy: AutonomyService,
  ) {}

  private readonly exclusions: Array<(run: TicketRunRow) => Promise<boolean>> = [];

  /** Runs that never ask for approval (evaluation runs: their pull requests are not for merging). */
  exclude(predicate: (run: TicketRunRow) => Promise<boolean>) {
    this.exclusions.push(predicate);
  }

  onModuleInit() {
    this.review.onReadiness((run, r) => this.sync(run, r.ready));
  }

  /**
   * Keeps approval requests in step with the gates: one pending request for the current head
   * when every gate passed; pending requests for another commit, or whose gates stopped
   * passing, are superseded (an approval never carries over to different code).
   */
  async sync(run: TicketRunRow, ready: boolean) {
    if (run.status !== "pr_opened" || !run.headSha || !run.prNumber) return;
    for (const excluded of this.exclusions) if (await excluded(run)) return;
    const open = await this.db
      .select()
      .from(mergeRequests)
      .where(and(eq(mergeRequests.ticketRunId, run.id), eq(mergeRequests.status, "pending")));
    for (const req of open) {
      if (req.headSha !== run.headSha || !ready) {
        await this.close(
          req,
          "superseded",
          req.headSha !== run.headSha
            ? "new commits since the gates passed"
            : "the quality gates no longer pass",
        );
      }
    }
    if (!ready) return;
    const [existing] = await this.db
      .select({ id: mergeRequests.id })
      .from(mergeRequests)
      .where(
        and(
          eq(mergeRequests.ticketRunId, run.id),
          eq(mergeRequests.headSha, run.headSha),
          inArray(mergeRequests.status, ["pending", "approved", "merged", "refused", "rejected"]),
        ),
      );
    if (existing) return;
    const created = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(mergeRequests)
        .values({
          orgId: run.orgId,
          projectId: run.projectId,
          ticketRunId: run.id,
          ticketId: run.ticketId,
          prNumber: run.prNumber!,
          headSha: run.headSha!,
        })
        .onConflictDoNothing()
        .returning();
      if (!row) return;
      await this.audit.append(tx, {
        orgId: run.orgId,
        actor: { type: "system", id: "merge" },
        action: "merge.requested",
        subject: { type: "ticket_run", id: run.id },
        payload: { requestId: row.id, prNumber: run.prNumber, headSha: run.headSha },
      });
      return row;
    });
    if (!created) return;
    const [ticket] = await this.db
      .select({ key: tickets.key, title: tickets.title })
      .from(tickets)
      .where(eq(tickets.id, run.ticketId));
    const name = `${ticket?.key}: ${ticket?.title}`;

    // MB-8: in autonomous mode, the platform may approve it itself (all conditions, or a person).
    const verdict = await this.autonomy.consider(run, created).catch((err: unknown) => {
      this.log.error(`autonomy check failed for run ${run.id}: ${String(err)}`);
      return { merge: false as const, reasons: ["the autonomy check failed"] };
    });
    if (verdict?.merge) {
      const [approved] = await this.db
        .select()
        .from(mergeRequests)
        .where(eq(mergeRequests.id, created.id));
      const result = await this.merge(approved!);
      if (result.status === "merged") {
        await this.notifications.notify({
          orgId: run.orgId,
          kind: "auto_merged",
          title: `Merged on its own: ${name}`,
          body: `Autonomous mode merged commit ${run.headSha!.slice(0, 7)} of pull request #${run.prNumber}: every gate green, risk low, the implementer's evaluation above the project's threshold.`,
          link: `/orgs/${run.orgId}/ticket-runs/${run.id}`,
          subject: { type: "merge_request", id: created.id },
        });
        return;
      }
      // GitHub refused (branch protection, conflicts) or the PR moved: a person takes over.
      if (result.status === "refused") {
        await this.notifications.notify({
          orgId: run.orgId,
          kind: "merge_approval",
          title: `Automatic merge refused: ${name}`,
          body: `Autonomous mode approved commit ${run.headSha!.slice(0, 7)}, but the merge was refused: ${result.error ?? "unknown"}. A person needs to look at it.`,
          link: `/orgs/${run.orgId}/approvals`,
          subject: { type: "merge_request", id: created.id },
        });
      }
      return;
    }
    const why = verdict
      ? ` Autonomous mode left it to a person: ${verdict.reasons.join("; ")}.`
      : "";
    await this.notifications.notify({
      orgId: run.orgId,
      kind: "merge_approval",
      title: `Approve merge: ${name}`,
      body: `Every quality gate passed on commit ${run.headSha!.slice(0, 7)} of pull request #${run.prNumber}. Approving merges exactly this commit.${why}`,
      link: `/orgs/${run.orgId}/approvals`,
      subject: { type: "merge_request", id: created.id },
    });
  }

  private async close(
    req: MergeRequestRow,
    status: MergeRequestRow["status"],
    error: string | null,
  ) {
    await this.db
      .update(mergeRequests)
      .set({ status, error, completedAt: sql`now()` })
      .where(eq(mergeRequests.id, req.id));
  }

  private async request(orgId: string, id: string) {
    const [req] = await this.db
      .select()
      .from(mergeRequests)
      .where(and(eq(mergeRequests.orgId, orgId), eq(mergeRequests.id, id)));
    if (!req) throw new NotFoundException("merge request not found");
    return req;
  }

  /** Approval requests for people (newest first), with what they need to decide. */
  async list(orgId: string, status?: string) {
    const rows = await this.db
      .select({
        request: mergeRequests,
        ticket: { key: tickets.key, title: tickets.title, planId: tickets.planId },
        run: { branch: ticketRuns.branch, prUrl: ticketRuns.prUrl, attempt: ticketRuns.attempt },
      })
      .from(mergeRequests)
      .innerJoin(tickets, eq(tickets.id, mergeRequests.ticketId))
      .innerJoin(ticketRuns, eq(ticketRuns.id, mergeRequests.ticketRunId))
      .where(
        and(
          eq(mergeRequests.orgId, orgId),
          status ? eq(mergeRequests.status, status as MergeRequestRow["status"]) : undefined,
        ),
      )
      .orderBy(desc(mergeRequests.createdAt))
      .limit(100);
    return rows.map((r) => ({ ...r.request, ticket: r.ticket, run: r.run }));
  }

  async forRun(orgId: string, runId: string) {
    return this.db
      .select()
      .from(mergeRequests)
      .where(and(eq(mergeRequests.orgId, orgId), eq(mergeRequests.ticketRunId, runId)))
      .orderBy(desc(mergeRequests.createdAt));
  }

  /** Records the approval for this exact commit, then merges. */
  async approve(orgId: string, id: string, userId: string, note: string) {
    const approved = await this.db.transaction(async (tx) => {
      const [req] = await tx
        .select()
        .from(mergeRequests)
        .where(and(eq(mergeRequests.orgId, orgId), eq(mergeRequests.id, id)))
        .for("update");
      if (!req) throw new NotFoundException("merge request not found");
      if (req.status !== "pending") {
        throw new ConflictException({
          code: "not_pending",
          message: `This request is ${req.status}${req.error ? `: ${req.error}` : ""}.`,
        });
      }
      const [row] = await tx
        .update(mergeRequests)
        .set({
          status: "approved",
          decidedBy: userId,
          decidedAt: sql`now()`,
          note: note.trim() || null,
        })
        .where(eq(mergeRequests.id, id))
        .returning();
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "merge.approved",
        subject: { type: "ticket_run", id: req.ticketRunId },
        payload: { requestId: id, headSha: req.headSha, note: note.trim().slice(0, 500) },
      });
      return row!;
    });
    return this.merge(approved);
  }

  /** Tries an approved-but-refused merge again (e.g. after a person approved on GitHub). */
  async retry(orgId: string, id: string, userId: string) {
    const req = await this.request(orgId, id);
    if (req.status !== "refused") {
      throw new ConflictException({
        code: "not_refused",
        message: `This request is ${req.status}.`,
      });
    }
    await this.db.transaction(async (tx) => {
      await tx
        .update(mergeRequests)
        .set({ status: "approved", error: null, completedAt: null })
        .where(eq(mergeRequests.id, id));
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "merge.retried",
        subject: { type: "ticket_run", id: req.ticketRunId },
        payload: { requestId: id, headSha: req.headSha },
      });
    });
    return this.merge({ ...req, status: "approved" });
  }

  async reject(orgId: string, id: string, userId: string, note: string) {
    if (!note.trim()) throw new ConflictException({ code: "note_required", message: "Say why." });
    const req = await this.request(orgId, id);
    if (req.status !== "pending") {
      throw new ConflictException({
        code: "not_pending",
        message: `This request is ${req.status}.`,
      });
    }
    await this.db.transaction(async (tx) => {
      await tx
        .update(mergeRequests)
        .set({
          status: "rejected",
          decidedBy: userId,
          decidedAt: sql`now()`,
          note: note.trim(),
          completedAt: sql`now()`,
        })
        .where(eq(mergeRequests.id, id));
      // A person said no: the ticket waits for a person to decide what next.
      await tx.update(tickets).set({ status: "blocked" }).where(eq(tickets.id, req.ticketId));
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "merge.rejected",
        subject: { type: "ticket_run", id: req.ticketRunId },
        payload: { requestId: id, note: note.trim().slice(0, 500) },
      });
    });
    return this.request(orgId, id);
  }

  /** Every check again, right before merging, then GitHub's merge API for the approved commit. */
  private async merge(req: MergeRequestRow) {
    const [run] = await this.db.select().from(ticketRuns).where(eq(ticketRuns.id, req.ticketRunId));
    const refuse = async (status: "refused" | "superseded", why: string) => {
      await this.db.transaction(async (tx) => {
        await tx
          .update(mergeRequests)
          .set({ status, error: why.slice(0, 2000), completedAt: sql`now()` })
          .where(eq(mergeRequests.id, req.id));
        await this.audit.append(tx, {
          orgId: req.orgId,
          actor: { type: "system", id: "merge" },
          action: status === "refused" ? "merge.refused" : "merge.superseded",
          subject: { type: "ticket_run", id: req.ticketRunId },
          payload: { requestId: req.id, reason: why.slice(0, 500) },
        });
      });
      return this.request(req.orgId, req.id);
    };

    if (!run || run.status !== "pr_opened" || run.headSha !== req.headSha) {
      return refuse("superseded", "the pull request changed after it was approved");
    }
    const gates = await this.review.mergeReadiness(req.orgId, run.id);
    if (!gates.ready) {
      return refuse("refused", `quality gates do not pass: ${gates.blockers.join("; ")}`);
    }
    const repo = await this.github.repoRef(req.orgId, run.projectId);
    if (!repo) return refuse("refused", "the project has no usable repository");
    let live;
    try {
      live = await this.github.client.getPullRequest(repo, req.prNumber);
    } catch (err) {
      return refuse("refused", `could not read the pull request: ${String(err)}`);
    }
    if (live.state !== "open" || live.merged)
      return refuse("superseded", "the pull request is not open");
    if (live.headSha !== req.headSha) {
      return refuse("superseded", "the pull request has commits that were not approved");
    }

    const [ticket] = await this.db.select().from(tickets).where(eq(tickets.id, run.ticketId));
    const [approver] = req.decidedBy
      ? await this.db.select({ email: users.email }).from(users).where(eq(users.id, req.decidedBy))
      : [];
    const [lastReview] = await this.db
      .select({ model: reviews.reviewerModel, outcome: reviews.outcome })
      .from(reviews)
      .where(eq(reviews.ticketRunId, run.id))
      .orderBy(desc(reviews.round))
      .limit(1);
    let merged: { sha: string };
    try {
      merged = await this.github.client.mergePullRequest(repo, req.prNumber, {
        sha: req.headSha,
        method: "squash",
        title: `${ticket!.key}: ${ticket!.title} (#${req.prNumber})`,
        message: [
          `Ticket: ${ticket!.key}`,
          `Agent run: ${run.id}`,
          lastReview
            ? `Reviewed-by: AIEM code reviewer (${lastReview.model}), ${lastReview.outcome?.replaceAll("_", " ")}`
            : "",
          req.auto
            ? "Approved-by: AIEM autonomous mode (all gates green, low risk, evaluated model)"
            : `Approved-by: ${approver?.email ?? req.decidedBy}`,
        ]
          .filter(Boolean)
          .join("\n"),
      });
    } catch (err) {
      // Branch protection, required checks or reviews, conflicts: GitHub decides; we record it.
      return refuse(
        "refused",
        `GitHub refused the merge: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    await this.db.transaction(async (tx) => {
      await tx
        .update(mergeRequests)
        .set({ status: "merged", mergeCommitSha: merged.sha, error: null, completedAt: sql`now()` })
        .where(eq(mergeRequests.id, req.id));
      await tx
        .update(ticketRuns)
        .set({ status: "merged", completedAt: sql`now()` })
        .where(eq(ticketRuns.id, run.id));
      await tx.update(tickets).set({ status: "merged" }).where(eq(tickets.id, run.ticketId));
      await this.audit.append(tx, {
        orgId: req.orgId,
        actor: req.auto
          ? { type: "system", id: "autonomy" }
          : { type: "user", id: req.decidedBy ?? "unknown" },
        action: "merge.completed",
        subject: { type: "ticket_run", id: run.id },
        payload: {
          requestId: req.id,
          prNumber: req.prNumber,
          headSha: req.headSha,
          mergeCommit: merged.sha,
          auto: req.auto,
        },
      });
    });
    await this.github.client
      .deleteBranch(repo.installationId, repo.repositoryId, repo.fullName, run.branch)
      .catch((err: unknown) => this.log.warn(`branch ${run.branch} not deleted: ${String(err)}`));
    await this.planning.ticketCompleted(ticket!.planId);
    return this.request(req.orgId, req.id);
  }
}
