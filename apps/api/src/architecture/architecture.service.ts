import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { AgentsService, MAX_RUN_ATTEMPTS } from "../agents/agents.service.js";
import { DB, type Db } from "../db/client.js";
import { BUDGET_LIMITS } from "../gateway/gateway.service.js";
import type { BudgetLimits } from "../gateway/budget.js";
import { ProjectsService } from "../projects/projects.service.js";
import {
  adrs,
  architectureVersions,
  decisionOptions,
  decisions,
  discussionMessages,
} from "./architecture.schema.js";
import { ARCHITECTS } from "./process.js";
import { WORKFLOW_RUNNER, type WorkflowRunner } from "./runner.js";

/** The agent runs in one architecture discussion (plus the PM if no analysis exists yet). */
const STEPS = [
  ...ARCHITECTS,
  "technical_lead_review",
  ...ARCHITECTS,
  "technical_lead_consolidation",
] as const;

@Injectable()
export class ArchitectureService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AgentsService) private readonly agents: AgentsService,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(WORKFLOW_RUNNER) private readonly runner: WorkflowRunner,
    @Inject(BUDGET_LIMITS) private readonly limits: BudgetLimits,
  ) {}

  /**
   * Worst-case cost of one discussion: each of the 8 runs at its estimate, never more than the
   * per-run cap (the gateway enforces it), times the retry allowance.
   */
  async estimate(orgId: string, projectId: string) {
    const requirements = await this.projects.listRequirements(orgId, projectId);
    if (requirements.length === 0) {
      throw new UnprocessableEntityException(
        "add at least one requirement before generating an architecture",
      );
    }
    const payload = { requirements: requirements.map((r) => r.body) };
    let maxUsd = 0;
    let live = false;
    const models = new Set<string>();
    for (const role of STEPS) {
      const e = await this.agents.estimate(orgId, role, payload);
      live = e.live;
      models.add(e.model);
      maxUsd += Math.min(this.limits.perRunUsd, e.maxUsdPerAttempt * MAX_RUN_ATTEMPTS);
    }
    return {
      live,
      runs: STEPS.length,
      models: [...models],
      maxUsd: Number(Math.min(maxUsd, this.limits.monthlyUsd).toFixed(2)),
      perRunCapUsd: this.limits.perRunUsd,
    };
  }

  async start(orgId: string, projectId: string, userId: string, confirm: boolean) {
    await this.projects.get(orgId, projectId);
    const estimate = await this.estimate(orgId, projectId);
    if (estimate.live && !confirm) {
      throw new ConflictException({
        code: "confirm_cost",
        message: `This runs ${estimate.runs} agent steps with real API credits: at most about US$${estimate.maxUsd.toFixed(2)} (each step is capped at US$${estimate.perRunCapUsd}). Send confirm: true to continue.`,
        estimate,
      });
    }
    const version = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"architecture:" + projectId}))`);
      const [busy] = await tx
        .select({ id: architectureVersions.id })
        .from(architectureVersions)
        .where(
          and(
            eq(architectureVersions.projectId, projectId),
            eq(architectureVersions.status, "generating"),
          ),
        );
      if (busy) throw new ConflictException({ code: "already_running", versionId: busy.id });
      const [n] = await tx
        .select({ v: sql<number>`coalesce(max(${architectureVersions.number}), 0)::int` })
        .from(architectureVersions)
        .where(eq(architectureVersions.projectId, projectId));
      const [row] = await tx
        .insert(architectureVersions)
        .values({ orgId, projectId, number: (n?.v ?? 0) + 1, createdBy: userId })
        .returning();
      return row!;
    });
    const workflowId = await this.runner.startArchitecture({
      orgId,
      projectId,
      versionId: version.id,
      userId,
    });
    const [updated] = await this.db
      .update(architectureVersions)
      .set({ workflowId })
      .where(eq(architectureVersions.id, version.id))
      .returning();
    return { ...updated!, durable: this.runner.durable };
  }

  list(orgId: string, projectId: string) {
    return this.db
      .select()
      .from(architectureVersions)
      .where(
        and(eq(architectureVersions.orgId, orgId), eq(architectureVersions.projectId, projectId)),
      )
      .orderBy(desc(architectureVersions.number));
  }

  /** A version with its decisions (options in order) and the discussion that produced them. */
  async get(orgId: string, versionId: string) {
    const [version] = await this.db
      .select()
      .from(architectureVersions)
      .where(and(eq(architectureVersions.orgId, orgId), eq(architectureVersions.id, versionId)));
    if (!version) throw new NotFoundException("architecture version not found");
    const rows = await this.db
      .select()
      .from(decisions)
      .where(eq(decisions.versionId, versionId))
      .orderBy(asc(decisions.createdAt), asc(decisions.id));
    const options = rows.length
      ? await this.db
          .select()
          .from(decisionOptions)
          .where(
            inArray(
              decisionOptions.decisionId,
              rows.map((d) => d.id),
            ),
          )
          .orderBy(asc(decisionOptions.position))
      : [];
    const discussion = await this.db
      .select()
      .from(discussionMessages)
      .where(eq(discussionMessages.versionId, versionId))
      .orderBy(asc(discussionMessages.round), asc(discussionMessages.createdAt));
    const records = await this.db
      .select({ id: adrs.id, number: adrs.number, title: adrs.title, body: adrs.body })
      .from(adrs)
      .where(eq(adrs.versionId, versionId))
      .orderBy(asc(adrs.number));
    return {
      ...version,
      decisions: rows.map((d) => ({ ...d, options: options.filter((o) => o.decisionId === d.id) })),
      discussion,
      adrs: records,
    };
  }
}
