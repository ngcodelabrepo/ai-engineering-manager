import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { AgentsService, MAX_RUN_ATTEMPTS } from "../agents/agents.service.js";
import { architectureVersions } from "../architecture/architecture.schema.js";
import { DecisionBoardService } from "../architecture/decision-board.service.js";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import type { BudgetLimits } from "../gateway/budget.js";
import { BUDGET_LIMITS } from "../gateway/gateway.service.js";
import { ProjectsService } from "../projects/projects.service.js";
import { ticketRuns } from "../execution/execution.schema.js";
import { criticalPath, cycleIfAdded, type Graph } from "./dag.js";
import {
  epics,
  milestones,
  plans,
  ticketDependencies,
  tickets,
  type TicketRow,
} from "./planning.schema.js";
import { PLANNER_ATTEMPTS } from "./process.js";
import { PLANNING_RUNNER, type PlanningRunner } from "./runner.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** A dependency is satisfied once its ticket is merged (or done). */
const COMPLETE = new Set<TicketRow["status"]>(["merged", "done"]);

/** Statuses the dependency graph decides; later statuses belong to execution (MA-10+). */
const PLANNED = new Set<TicketRow["status"]>(["backlog", "ready", "blocked"]);

@Injectable()
export class PlanningService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AgentsService) private readonly agents: AgentsService,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(DecisionBoardService) private readonly board: DecisionBoardService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PLANNING_RUNNER) private readonly runner: PlanningRunner,
    @Inject(BUDGET_LIMITS) private readonly limits: BudgetLimits,
  ) {}

  private async locked(orgId: string, projectId: string) {
    await this.projects.get(orgId, projectId);
    const version = await this.board.lockedVersion(orgId, projectId);
    if (!version) {
      throw new ConflictException({
        code: "architecture_not_locked",
        message: "Approve the architecture before generating tickets.",
      });
    }
    return version;
  }

  /** Worst case: every planner attempt at its estimate, each capped by the per-run limit. */
  async estimate(orgId: string, projectId: string) {
    const version = await this.locked(orgId, projectId);
    const e = await this.agents.estimate(orgId, "project_planner", {
      architectureVersion: version.number,
      summary: version.summary,
    });
    const perAttempt = Math.min(this.limits.perRunUsd, e.maxUsdPerAttempt * MAX_RUN_ATTEMPTS);
    return {
      live: e.live,
      runs: PLANNER_ATTEMPTS,
      models: [e.model],
      maxUsd: Number(Math.min(perAttempt * PLANNER_ATTEMPTS, this.limits.monthlyUsd).toFixed(2)),
      perRunCapUsd: this.limits.perRunUsd,
      architectureVersionId: version.id,
    };
  }

  async start(orgId: string, projectId: string, userId: string, confirm: boolean) {
    const estimate = await this.estimate(orgId, projectId);
    if (estimate.live && !confirm) {
      throw new ConflictException({
        code: "confirm_cost",
        message: `Planning uses real API credits: at most about US$${estimate.maxUsd.toFixed(2)} (${estimate.runs} planner attempts, each capped at US$${estimate.perRunCapUsd}). Send confirm: true to continue.`,
        estimate,
      });
    }
    const plan = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"planning:" + projectId}))`);
      const [busy] = await tx
        .select({ id: plans.id })
        .from(plans)
        .where(and(eq(plans.projectId, projectId), eq(plans.status, "generating")));
      if (busy) throw new ConflictException({ code: "already_running", planId: busy.id });
      const [n] = await tx
        .select({ v: sql<number>`coalesce(max(${plans.number}), 0)::int` })
        .from(plans)
        .where(eq(plans.projectId, projectId));
      const [row] = await tx
        .insert(plans)
        .values({
          orgId,
          projectId,
          architectureVersionId: estimate.architectureVersionId,
          number: (n?.v ?? 0) + 1,
          createdBy: userId,
        })
        .returning();
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "plan.requested",
        subject: { type: "plan", id: row!.id },
        payload: { projectId, architectureVersionId: estimate.architectureVersionId },
      });
      return row!;
    });
    const workflowId = await this.runner.startPlanning({
      orgId,
      projectId,
      planId: plan.id,
      userId,
    });
    const [updated] = await this.db
      .update(plans)
      .set({ workflowId })
      .where(eq(plans.id, plan.id))
      .returning();
    return { ...updated!, durable: this.runner.durable };
  }

  async list(orgId: string, projectId: string) {
    await this.projects.get(orgId, projectId);
    return this.db
      .select({
        id: plans.id,
        number: plans.number,
        status: plans.status,
        error: plans.error,
        architectureVersionId: plans.architectureVersionId,
        createdAt: plans.createdAt,
        completedAt: plans.completedAt,
      })
      .from(plans)
      .where(and(eq(plans.orgId, orgId), eq(plans.projectId, projectId)))
      .orderBy(desc(plans.number));
  }

  async get(orgId: string, planId: string) {
    const [plan] = await this.db
      .select()
      .from(plans)
      .where(and(eq(plans.orgId, orgId), eq(plans.id, planId)));
    if (!plan) throw new NotFoundException("plan not found");
    const [version] = await this.db
      .select({ id: architectureVersions.id, number: architectureVersions.number })
      .from(architectureVersions)
      .where(eq(architectureVersions.id, plan.architectureVersionId));
    const ms = await this.db
      .select()
      .from(milestones)
      .where(eq(milestones.planId, planId))
      .orderBy(asc(milestones.position));
    const es = await this.db
      .select()
      .from(epics)
      .where(eq(epics.planId, planId))
      .orderBy(asc(epics.position));
    const ts = await this.db
      .select()
      .from(tickets)
      .where(eq(tickets.planId, planId))
      .orderBy(asc(tickets.position));
    const deps = ts.length
      ? await this.db
          .select()
          .from(ticketDependencies)
          .where(
            inArray(
              ticketDependencies.ticketId,
              ts.map((t) => t.id),
            ),
          )
      : [];
    const runs = ts.length
      ? await this.db
          .select({
            id: ticketRuns.id,
            ticketId: ticketRuns.ticketId,
            status: ticketRuns.status,
            prUrl: ticketRuns.prUrl,
          })
          .from(ticketRuns)
          .where(
            inArray(
              ticketRuns.ticketId,
              ts.map((t) => t.id),
            ),
          )
          .orderBy(desc(ticketRuns.createdAt))
      : [];
    const keyOf = new Map(ts.map((t) => [t.id, t.key]));
    const epicKey = new Map(es.map((e) => [e.id, e.key]));
    const milestoneKey = new Map(ms.map((m) => [m.id, m.key]));
    return {
      ...plan,
      architectureVersion: version ?? null,
      milestones: ms,
      epics: es.map((e) => ({ ...e, milestoneKey: milestoneKey.get(e.milestoneId) })),
      tickets: ts.map((t) => ({
        ...t,
        epicKey: epicKey.get(t.epicId),
        parentKey: t.parentId ? keyOf.get(t.parentId) : null,
        dependsOn: deps.filter((d) => d.ticketId === t.id).map((d) => keyOf.get(d.dependsOnId)!),
        latestRun: runs.find((r) => r.ticketId === t.id) ?? null,
      })),
    };
  }

  private async editablePlanTickets(tx: Tx, orgId: string, planId: string) {
    const [plan] = await tx
      .select()
      .from(plans)
      .where(and(eq(plans.orgId, orgId), eq(plans.id, planId)))
      .for("update");
    if (!plan) throw new NotFoundException("plan not found");
    if (plan.status !== "ready") {
      throw new ConflictException({
        code: "plan_not_current",
        message: `Only the current plan can change; this one is ${plan.status}.`,
      });
    }
    const ts = await tx.select().from(tickets).where(eq(tickets.planId, planId));
    const deps = await tx
      .select()
      .from(ticketDependencies)
      .where(
        inArray(
          ticketDependencies.ticketId,
          ts.map((t) => t.id),
        ),
      );
    return { plan, ts, deps };
  }

  /**
   * Adds "ticket depends on dependsOn" (spec Part 8.3). A dependency that would close a cycle
   * is rejected with the cycle path. Statuses and the critical path are recomputed.
   */
  async addDependency(
    orgId: string,
    planId: string,
    ticketRef: string,
    dependsOnRef: string,
    userId: string,
  ) {
    return this.db.transaction(async (tx) => {
      const { ts, deps } = await this.editablePlanTickets(tx, orgId, planId);
      const find = (ref: string) => ts.find((t) => t.id === ref || t.key === ref);
      const ticket = find(ticketRef);
      const target = find(dependsOnRef);
      if (!ticket) throw new NotFoundException("ticket not found in this plan");
      if (!target)
        throw new UnprocessableEntityException("dependsOn must be a ticket in the same plan");
      const keyOf = new Map(ts.map((t) => [t.id, t.key]));
      const graph: Graph = new Map(
        ts.map((t) => [
          t.key,
          deps.filter((d) => d.ticketId === t.id).map((d) => keyOf.get(d.dependsOnId)!),
        ]),
      );
      if (graph.get(ticket.key)!.includes(target.key)) return this.recompute(tx, planId);
      const cycle = cycleIfAdded(graph, ticket.key, target.key);
      if (cycle) {
        throw new UnprocessableEntityException({
          code: "dependency_cycle",
          message: `That would create a dependency cycle: ${cycle.join(" -> ")}`,
          cycle,
        });
      }
      await tx.insert(ticketDependencies).values({ ticketId: ticket.id, dependsOnId: target.id });
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "ticket.dependency_added",
        subject: { type: "ticket", id: ticket.id },
        payload: { planId, ticket: ticket.key, dependsOn: target.key },
      });
      return this.recompute(tx, planId);
    });
  }

  async removeDependency(
    orgId: string,
    planId: string,
    ticketRef: string,
    dependsOnRef: string,
    userId: string,
  ) {
    return this.db.transaction(async (tx) => {
      const { ts } = await this.editablePlanTickets(tx, orgId, planId);
      const find = (ref: string) => ts.find((t) => t.id === ref || t.key === ref);
      const ticket = find(ticketRef);
      const target = find(dependsOnRef);
      if (!ticket || !target) throw new NotFoundException("ticket not found in this plan");
      const removed = await tx
        .delete(ticketDependencies)
        .where(
          and(
            eq(ticketDependencies.ticketId, ticket.id),
            eq(ticketDependencies.dependsOnId, target.id),
          ),
        )
        .returning();
      if (removed.length) {
        await this.audit.append(tx, {
          orgId,
          actor: { type: "user", id: userId },
          action: "ticket.dependency_removed",
          subject: { type: "ticket", id: ticket.id },
          payload: { planId, ticket: ticket.key, dependsOn: target.key },
        });
      }
      return this.recompute(tx, planId);
    });
  }

  /** Ready when every dependency is done (or none), otherwise backlog; critical path again. */
  private async recompute(tx: Tx, planId: string) {
    const ts = await tx.select().from(tickets).where(eq(tickets.planId, planId));
    const deps = await tx
      .select()
      .from(ticketDependencies)
      .where(
        inArray(
          ticketDependencies.ticketId,
          ts.map((t) => t.id),
        ),
      );
    const byId = new Map(ts.map((t) => [t.id, t]));
    const drafts = ts.map((t) => ({
      key: t.key,
      complexity: t.complexity,
      dependsOn: deps.filter((d) => d.ticketId === t.id).map((d) => byId.get(d.dependsOnId)!.key),
    }));
    const critical = new Set(criticalPath(drafts));
    for (const t of ts) {
      const waiting = deps.some(
        (d) => d.ticketId === t.id && !COMPLETE.has(byId.get(d.dependsOnId)!.status),
      );
      const status =
        PLANNED.has(t.status) && t.status !== "blocked"
          ? waiting
            ? "backlog"
            : "ready"
          : t.status;
      const onCriticalPath = critical.has(t.key);
      if (status !== t.status || onCriticalPath !== t.onCriticalPath) {
        await tx.update(tickets).set({ status, onCriticalPath }).where(eq(tickets.id, t.id));
      }
    }
    return { planId, criticalPath: [...critical] };
  }

  /** A ticket was merged: tickets waiting only on finished work become ready. */
  async ticketCompleted(planId: string) {
    return this.db.transaction((tx) => this.recompute(tx, planId));
  }
}
