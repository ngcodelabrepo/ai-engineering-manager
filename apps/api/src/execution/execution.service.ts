import { languageSandboxProblem } from "./languages.js";
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { qaRunId } from "./steps.js";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { AllocationService } from "../allocation/allocation.service.js";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import type { BudgetLimits } from "../gateway/budget.js";
import { modelInvocations } from "../gateway/gateway.schema.js";
import { BUDGET_LIMITS, GatewayService } from "../gateway/gateway.service.js";
import { GitHubService } from "../github/github.service.js";
import { plans, tickets } from "../planning/planning.schema.js";
import type { SandboxRunner } from "../sandbox/runner.js";
import { SANDBOX_RUNNER } from "./config.js";
import { ACTIVE_RUN_STATUSES, fixCycles, ticketRuns } from "./execution.schema.js";
import { TICKET_RUNNER, type TicketRunner } from "./runner.js";
import { branchFor } from "./steps.js";

@Injectable()
export class ExecutionService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AllocationService) private readonly allocation: AllocationService,
    @Inject(GatewayService) private readonly gateway: GatewayService,
    @Inject(GitHubService) private readonly github: GitHubService,
    @Inject(SANDBOX_RUNNER) private readonly sandbox: SandboxRunner,
    @Inject(TICKET_RUNNER) private readonly runner: TicketRunner,
    @Inject(BUDGET_LIMITS) private readonly limits: BudgetLimits,
  ) {}

  private async ticket(orgId: string, ticketId: string) {
    const [row] = await this.db
      .select({ ticket: tickets, plan: plans })
      .from(tickets)
      .innerJoin(plans, eq(plans.id, tickets.planId))
      .where(and(eq(plans.orgId, orgId), eq(tickets.id, ticketId)));
    if (!row) throw new NotFoundException("ticket not found");
    return row;
  }

  /** What a run may spend at most: the per-run cap, within what the ticket has left. */
  /** MC-1: refuses clearly when the project's language has no sandbox image here. */
  private async requireLanguageSandbox(orgId: string, projectId: string) {
    const profile = await this.github.languageProfile(orgId, projectId);
    const problem = await languageSandboxProblem(this.sandbox, profile);
    if (problem) throw new ServiceUnavailableException(problem);
  }

  async estimate(orgId: string, ticketId: string) {
    const { ticket } = await this.ticket(orgId, ticketId);
    const [spent] = await this.db
      .select({ usd: sql<number>`coalesce(sum(${modelInvocations.costUsd}), 0)::float8` })
      .from(modelInvocations)
      .where(and(eq(modelInvocations.orgId, orgId), eq(modelInvocations.ticketId, ticket.id)));
    const ticketLeft = Math.max(0, this.limits.perTicketUsd - Number(spent?.usd ?? 0));
    return {
      live: this.gateway.live,
      mode: this.gateway.live ? "agent" : "scripted",
      maxUsd: Number(Math.min(this.limits.perRunUsd, ticketLeft).toFixed(2)),
      perRunCapUsd: this.limits.perRunUsd,
      ticketSpentUsd: Number(Number(spent?.usd ?? 0).toFixed(4)),
      perTicketCapUsd: this.limits.perTicketUsd,
    };
  }

  /**
   * Starts an agent on a ready ticket. 409s: not the current plan, not ready, a run already
   * active, no linked repository, sandbox unavailable, or (with real model calls) cost not
   * confirmed.
   */
  async start(orgId: string, ticketId: string, userId: string, confirm: boolean) {
    const { ticket, plan } = await this.ticket(orgId, ticketId);
    if (plan.status !== "ready") {
      throw new ConflictException({
        code: "plan_not_current",
        message: "Only tickets of the current plan run.",
      });
    }
    if (ticket.status !== "ready") {
      throw new ConflictException({
        code: "ticket_not_ready",
        message: `This ticket is ${ticket.status.replace("_", " ")}; only ready tickets (dependencies done) run.`,
      });
    }
    if (!(await this.github.getLink(orgId, plan.projectId))) {
      throw new ConflictException({
        code: "no_repository",
        message: "Link a repository to the project first.",
      });
    }
    await this.requireLanguageSandbox(orgId, plan.projectId);
    const estimate = await this.estimate(orgId, ticketId);
    if (estimate.maxUsd <= 0) {
      throw new ConflictException({
        code: "budget_exceeded",
        message: "This ticket's budget is spent.",
      });
    }
    if (estimate.live && !confirm) {
      throw new ConflictException({
        code: "confirm_cost",
        message: `An agent run uses real API credits: at most US$${estimate.maxUsd.toFixed(2)} for the implementation plus at most US$${estimate.perRunCapUsd.toFixed(2)} for the independent review (per-run cap US$${estimate.perRunCapUsd}; this ticket has used US$${estimate.ticketSpentUsd.toFixed(2)} of US$${estimate.perTicketCapUsd}). Send confirm: true to continue.`,
        estimate,
      });
    }

    // Model choice first (its own write), then the run under the ticket's lock.
    const [prior] = await this.db
      .select({ v: sql<number>`count(*)::int` })
      .from(ticketRuns)
      .where(eq(ticketRuns.ticketId, ticketId));
    const nextAttempt = (prior?.v ?? 0) + 1;
    const allocation = await this.allocation.allocate(
      orgId,
      {
        responsibility: "feature_implementation",
        complexity: ticket.complexity,
        attempt: nextAttempt,
      },
      { type: "ticket", id: ticketId },
    );
    const run = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"ticket-run:" + ticketId}))`);
      const [busy] = await tx
        .select({ id: ticketRuns.id })
        .from(ticketRuns)
        .where(
          and(
            eq(ticketRuns.ticketId, ticketId),
            inArray(ticketRuns.status, [...ACTIVE_RUN_STATUSES]),
          ),
        );
      if (busy) throw new ConflictException({ code: "already_running", runId: busy.id });
      const [n] = await tx
        .select({ v: sql<number>`count(*)::int` })
        .from(ticketRuns)
        .where(eq(ticketRuns.ticketId, ticketId));
      const attempt = (n?.v ?? 0) + 1;
      if (attempt !== nextAttempt) throw new ConflictException({ code: "already_running" });
      const [row] = await tx
        .insert(ticketRuns)
        .values({
          orgId,
          projectId: plan.projectId,
          ticketId,
          attempt,
          mode: estimate.mode,
          model: [allocation.model, ...allocation.fallbacks].join(","),
          effort: allocation.effort,
          allocationId: allocation.id,
          branch: branchFor(ticket.key, ticket.title, attempt),
          createdBy: userId,
        })
        .returning();
      await tx.update(tickets).set({ status: "in_progress" }).where(eq(tickets.id, ticketId));
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "ticket_run.requested",
        subject: { type: "ticket", id: ticketId },
        payload: {
          runId: row!.id,
          mode: estimate.mode,
          model: allocation.model,
          tier: allocation.tier,
          maxUsd: estimate.maxUsd,
        },
      });
      return row!;
    });
    const workflowId = await this.runner.start({ orgId, runId: run.id });
    const [updated] = await this.db
      .update(ticketRuns)
      .set({ workflowId })
      .where(eq(ticketRuns.id, run.id))
      .returning();
    return { ...updated!, durable: this.runner.durable };
  }

  async listForTicket(orgId: string, ticketId: string) {
    await this.ticket(orgId, ticketId);
    return this.db
      .select({
        id: ticketRuns.id,
        attempt: ticketRuns.attempt,
        status: ticketRuns.status,
        mode: ticketRuns.mode,
        branch: ticketRuns.branch,
        prUrl: ticketRuns.prUrl,
        error: ticketRuns.error,
        createdAt: ticketRuns.createdAt,
        completedAt: ticketRuns.completedAt,
      })
      .from(ticketRuns)
      .where(and(eq(ticketRuns.orgId, orgId), eq(ticketRuns.ticketId, ticketId)))
      .orderBy(desc(ticketRuns.createdAt));
  }

  async get(orgId: string, runId: string) {
    const [run] = await this.db
      .select()
      .from(ticketRuns)
      .where(and(eq(ticketRuns.orgId, orgId), eq(ticketRuns.id, runId)));
    if (!run) throw new NotFoundException("ticket run not found");
    const [cost] = await this.db
      .select({
        usd: sql<number>`coalesce(sum(${modelInvocations.costUsd}), 0)::float8`,
        calls: sql<number>`count(*) filter (where ${modelInvocations.status} = 'completed')::int`,
      })
      .from(modelInvocations)
      // The run's own calls and its QA agent's (MB-4).
      .where(inArray(modelInvocations.runId, [runId, qaRunId(runId)]));
    const [ticket] = await this.db
      .select({ key: tickets.key, title: tickets.title, planId: tickets.planId })
      .from(tickets)
      .where(eq(tickets.id, run.ticketId));
    const cycles = await this.db
      .select()
      .from(fixCycles)
      .where(eq(fixCycles.ticketRunId, run.id))
      .orderBy(fixCycles.cycle);
    return {
      ...run,
      ticket,
      fixCycles: cycles,
      costUsd: Number(cost?.usd ?? 0),
      modelCalls: Number(cost?.calls ?? 0),
    };
  }

  /** A person takes over a blocked ticket: back to ready, so it can run again. */
  async unblock(orgId: string, ticketId: string, userId: string) {
    const { ticket } = await this.ticket(orgId, ticketId);
    if (ticket.status !== "blocked") {
      throw new ConflictException({
        code: "not_blocked",
        message: `This ticket is ${ticket.status.replace("_", " ")}.`,
      });
    }
    await this.db.transaction(async (tx) => {
      await tx.update(tickets).set({ status: "ready" }).where(eq(tickets.id, ticketId));
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "ticket.unblocked",
        subject: { type: "ticket", id: ticketId },
        payload: { key: ticket.key },
      });
    });
    return { id: ticketId, status: "ready" };
  }
}
