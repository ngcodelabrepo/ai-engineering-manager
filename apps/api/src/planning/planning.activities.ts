import { Inject, Injectable } from "@nestjs/common";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { agentRoleVersions, agentRoles, agentRuns } from "../agents/agents.schema.js";
import { AgentsService } from "../agents/agents.service.js";
import { adrs, architectureVersions, decisions } from "../architecture/architecture.schema.js";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { ProjectsService } from "../projects/projects.service.js";
import { criticalPath, topologicalOrder, validatePlan, type DraftPlan } from "./dag.js";
import { epics, milestones, plans, ticketDependencies, tickets } from "./planning.schema.js";
import type { PlannerResult, PlanningActivities, PlanningInput } from "./process.js";

/** Side effects of the planning process. Every method is safe to retry. */
@Injectable()
export class PlanningActivitiesService implements PlanningActivities {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AgentsService) private readonly agents: AgentsService,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async loadPlanningContext(input: PlanningInput): Promise<Record<string, unknown>> {
    const [plan] = await this.db.select().from(plans).where(eq(plans.id, input.planId));
    if (!plan) throw new Error("plan not found");
    const [version] = await this.db
      .select()
      .from(architectureVersions)
      .where(eq(architectureVersions.id, plan.architectureVersionId));
    if (!version?.lockedAt) throw new Error("the architecture is not locked");
    const project = await this.projects.get(input.orgId, input.projectId);
    const requirements = await this.projects.listRequirements(input.orgId, input.projectId);
    const decided = await this.db
      .select({
        category: decisions.category,
        technology: decisions.selected,
        rationale: decisions.rationale,
        dependsOn: decisions.dependsOn,
      })
      .from(decisions)
      .where(eq(decisions.versionId, version.id))
      .orderBy(asc(decisions.createdAt));
    const records = await this.db
      .select({ number: adrs.number, title: adrs.title })
      .from(adrs)
      .where(eq(adrs.versionId, version.id))
      .orderBy(asc(adrs.number));
    const [analysis] = await this.db
      .select({ output: agentRuns.output })
      .from(agentRuns)
      .innerJoin(agentRoleVersions, eq(agentRoleVersions.id, agentRuns.roleVersionId))
      .innerJoin(agentRoles, eq(agentRoles.id, agentRoleVersions.roleId))
      .where(
        and(
          eq(agentRuns.projectId, input.projectId),
          eq(agentRoles.key, "product_manager"),
          eq(agentRuns.status, "succeeded"),
        ),
      )
      .orderBy(desc(agentRuns.createdAt))
      .limit(1);
    return {
      project: { name: project.name, description: project.description },
      requirements: requirements.map((r) => ({ id: r.requirementId, kind: r.kind, text: r.body })),
      userStories: (analysis?.output as { userStories?: unknown[] } | null)?.userStories ?? [],
      lockedArchitecture: {
        version: version.number,
        summary: version.summary,
        decisions: decided,
        openRisks: version.openRisks,
        adrs: records.map((a) => `ADR-${a.number}: ${a.title}`),
      },
    };
  }

  async runPlanner(args: {
    input: PlanningInput;
    step: string;
    payload: Record<string, unknown>;
  }): Promise<PlannerResult> {
    const { done } = await this.agents.start("project_planner", args.payload, {
      orgId: args.input.orgId,
      projectId: args.input.projectId,
      userId: args.input.userId,
      idempotencyKey: `planning:${args.input.planId}:${args.step}`,
    });
    const run = await done;
    return {
      runId: run.id,
      ok: run.status === "succeeded",
      output: run.output ?? undefined,
      error: run.error ?? undefined,
    };
  }

  async savePlan(args: { input: PlanningInput; plan: DraftPlan }): Promise<void> {
    const { input, plan } = args;
    const errors = validatePlan(plan);
    if (errors.length) throw new Error(`invalid plan: ${errors.join("; ")}`);
    const critical = new Set(criticalPath(plan.tickets));
    const order = topologicalOrder(plan.tickets);

    await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(plans).where(eq(plans.id, input.planId)).for("update");
      if (!row || row.status !== "generating") return; // already saved: retry is a no-op

      const milestoneIds = new Map<string, string>();
      for (const [i, m] of plan.milestones.entries()) {
        const [r] = await tx
          .insert(milestones)
          .values({ planId: row.id, key: m.key, position: i + 1, title: m.title, goal: m.goal })
          .returning({ id: milestones.id });
        milestoneIds.set(m.key, r!.id);
      }
      const epicIds = new Map<string, string>();
      for (const [i, e] of plan.epics.entries()) {
        const [r] = await tx
          .insert(epics)
          .values({
            planId: row.id,
            milestoneId: milestoneIds.get(e.milestoneKey)!,
            key: e.key,
            position: i + 1,
            title: e.title,
            description: e.description,
          })
          .returning({ id: epics.id });
        epicIds.set(e.key, r!.id);
      }
      const ticketIds = new Map<string, string>();
      const byKey = new Map(plan.tickets.map((t) => [t.key, t]));
      for (const [i, key] of order.entries()) {
        const t = byKey.get(key)!;
        const [r] = await tx
          .insert(tickets)
          .values({
            planId: row.id,
            architectureVersionId: row.architectureVersionId,
            epicId: epicIds.get(t.epicKey)!,
            key: t.key,
            position: i + 1,
            title: t.title,
            description: t.description,
            businessContext: t.businessContext,
            technicalContext: t.technicalContext,
            acceptanceCriteria: t.acceptanceCriteria,
            priority: t.priority,
            complexity: t.complexity,
            assignedRole: t.assignedRole,
            requiredSkills: t.requiredSkills,
            deliverables: t.deliverables,
            testingRequirements: t.testingRequirements,
            reviewRequirements: t.reviewRequirements,
            service: t.service,
            userStoryIds: t.userStoryIds,
            status: t.dependsOn.length ? "backlog" : "ready",
            onCriticalPath: critical.has(t.key),
          })
          .returning({ id: tickets.id });
        ticketIds.set(t.key, r!.id);
      }
      for (const t of plan.tickets) {
        if (t.parentKey) {
          await tx
            .update(tickets)
            .set({ parentId: ticketIds.get(t.parentKey)! })
            .where(eq(tickets.id, ticketIds.get(t.key)!));
        }
        for (const d of new Set(t.dependsOn)) {
          await tx
            .insert(ticketDependencies)
            .values({ ticketId: ticketIds.get(t.key)!, dependsOnId: ticketIds.get(d)! });
        }
      }
      await tx
        .update(plans)
        .set({ status: "superseded" })
        .where(
          and(eq(plans.projectId, row.projectId), eq(plans.status, "ready"), ne(plans.id, row.id)),
        );
      await tx
        .update(plans)
        .set({ status: "ready", summary: plan.summary, completedAt: sql`now()` })
        .where(eq(plans.id, row.id));
      await this.audit.append(tx, {
        orgId: input.orgId,
        actor: { type: "system", id: "planning" },
        action: "plan.ready",
        subject: { type: "plan", id: row.id },
        payload: {
          projectId: row.projectId,
          architectureVersionId: row.architectureVersionId,
          milestones: plan.milestones.length,
          epics: plan.epics.length,
          tickets: plan.tickets.length,
          criticalPath: [...critical],
        },
      });
    });
  }

  async failPlan(args: { input: PlanningInput; reason: string }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(plans)
        .set({ status: "failed", error: args.reason.slice(0, 2000), completedAt: sql`now()` })
        .where(and(eq(plans.id, args.input.planId), eq(plans.status, "generating")))
        .returning();
      if (!row) return;
      await this.audit.append(tx, {
        orgId: args.input.orgId,
        actor: { type: "system", id: "planning" },
        action: "plan.failed",
        subject: { type: "plan", id: row.id },
        payload: { projectId: row.projectId, reason: row.error },
      });
    });
  }
}
