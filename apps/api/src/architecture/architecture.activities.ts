import { Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, sql } from "drizzle-orm";
import { agentRoleVersions, agentRoles, agentRuns } from "../agents/agents.schema.js";
import { AgentsService } from "../agents/agents.service.js";
import { DECISION_CATEGORIES } from "../agents/roles/architecture.js";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { ProjectsService } from "../projects/projects.service.js";
import {
  architectureVersions,
  decisionOptions,
  decisions,
  discussionMessages,
  type OpenRisk,
} from "./architecture.schema.js";
import type { AgentStepResult, ArchitectureActivities, ArchitectureInput } from "./process.js";

/** Which decision category a hard-constraint tech preference fixes. */
const LAYER_TO_CATEGORY: Record<string, string> = {
  backend: "backend_language",
  frontend: "frontend_framework",
  mobile: "mobile_framework",
  database: "database",
  cloud: "hosting",
};

interface ConsolidatedOption {
  technology: string;
  summary: string;
  advantages: string[];
  disadvantages: string[];
  scalability: string;
  performance: string;
  security: string;
  operationalComplexity: string;
  cost: string;
  compatibility: string;
}
interface ConsolidatedDecision {
  category: string;
  title: string;
  context: string;
  options: ConsolidatedOption[];
  recommended: string;
  rationale: string;
  dependsOn: string[];
}

/**
 * The side effects of the architecture process. Used by the Temporal worker (durable) and by
 * the in-process runner (tests). Every method is safe to retry.
 */
@Injectable()
export class ArchitectureActivitiesService implements ArchitectureActivities {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AgentsService) private readonly agents: AgentsService,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async loadContext(input: ArchitectureInput): Promise<Record<string, unknown>> {
    const project = await this.projects.get(input.orgId, input.projectId);
    const requirements = await this.projects.listRequirements(input.orgId, input.projectId);
    const preferences = await this.projects.listTechPreferences(input.orgId, input.projectId);
    const base = {
      project: { name: project.name, description: project.description },
      requirements: requirements.map((r) => ({ id: r.requirementId, kind: r.kind, text: r.body })),
      technologyPreferences: preferences.map((p) => ({
        layer: p.layer,
        preference: p.preference,
        hardConstraint: p.isHardConstraint,
      })),
    };
    // Reuse the latest successful requirements analysis, or run the Product Manager now.
    const [latest] = await this.db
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
    let analysis = latest?.output ?? null;
    if (!analysis) {
      const pm = await this.runAgent({
        input,
        step: "r0:product_manager",
        roleKey: "product_manager",
        payload: base,
      });
      if (!pm.ok) throw new Error(`requirements analysis failed: ${pm.error}`);
      analysis = pm.output!;
    }
    return { ...base, requirementsAnalysis: analysis };
  }

  async runAgent(args: {
    input: ArchitectureInput;
    step: string;
    roleKey: string;
    payload: Record<string, unknown>;
  }): Promise<AgentStepResult> {
    const { done } = await this.agents.start(args.roleKey, args.payload, {
      orgId: args.input.orgId,
      projectId: args.input.projectId,
      userId: args.input.userId,
      idempotencyKey: `architecture:${args.input.versionId}:${args.step}`,
    });
    const run = await done;
    return {
      runId: run.id,
      ok: run.status === "succeeded",
      output: run.output ?? undefined,
      error: run.error ?? undefined,
    };
  }

  async recordMessage(args: {
    versionId: string;
    round: number;
    role: string;
    kind: "proposal" | "objections" | "revision" | "consolidation";
    agentRunId: string;
    body: Record<string, unknown>;
  }): Promise<void> {
    // Idempotent: one message per version, round, role and kind.
    const [exists] = await this.db
      .select({ id: discussionMessages.id })
      .from(discussionMessages)
      .where(
        and(
          eq(discussionMessages.versionId, args.versionId),
          eq(discussionMessages.round, args.round),
          eq(discussionMessages.role, args.role),
          eq(discussionMessages.kind, args.kind),
        ),
      );
    if (exists) return;
    await this.db.insert(discussionMessages).values(args);
  }

  async complete(args: {
    input: ArchitectureInput;
    consolidation: Record<string, unknown>;
  }): Promise<void> {
    const { input } = args;
    const out = args.consolidation as {
      summary: string;
      decisions: ConsolidatedDecision[];
      openRisks: OpenRisk[];
    };
    const prefs = await this.projects.listTechPreferences(input.orgId, input.projectId);
    const fixed = new Map(
      prefs
        .filter((p) => p.isHardConstraint && LAYER_TO_CATEGORY[p.layer])
        .map((p) => [LAYER_TO_CATEGORY[p.layer]!, p.preference]),
    );
    const risks = [...out.openRisks];

    await this.db.transaction(async (tx) => {
      const [version] = await tx
        .select()
        .from(architectureVersions)
        .where(eq(architectureVersions.id, input.versionId))
        .for("update");
      if (!version || version.status !== "generating") return; // already completed: retry is a no-op

      const seen = new Set<string>();
      for (const d of out.decisions) {
        if (
          seen.has(d.category) ||
          !(DECISION_CATEGORIES as readonly string[]).includes(d.category)
        )
          continue;
        seen.add(d.category);
        let recommended = d.recommended;
        let options = d.options;
        let source: "ai" | "user" = "ai";
        const userChoice = fixed.get(d.category);
        if (userChoice) {
          source = "user";
          if (recommended.toLowerCase() !== userChoice.toLowerCase()) {
            risks.push({
              risk: `For ${d.category} the Technical Lead recommended ${recommended}; your fixed choice ${userChoice} was kept.`,
              raisedBy: "platform",
              severity: "minor",
            });
            recommended = userChoice;
          }
          if (!options.some((o) => o.technology.toLowerCase() === userChoice.toLowerCase())) {
            options = [userOption(userChoice), ...options];
          }
        }
        const [row] = await tx
          .insert(decisions)
          .values({
            versionId: input.versionId,
            category: d.category,
            title: d.title,
            context: d.context,
            source,
            recommended,
            rationale:
              source === "user" ? `Selected by the project owner. ${d.rationale}` : d.rationale,
            dependsOn: d.dependsOn,
          })
          .returning({ id: decisions.id });
        for (const [i, o] of options.entries()) {
          await tx.insert(decisionOptions).values({
            decisionId: row!.id,
            position: i,
            ...o,
            recommended: o.technology.toLowerCase() === recommended.toLowerCase(),
          });
        }
      }
      // A fixed choice the Technical Lead left out still becomes a (user) decision.
      for (const [category, choice] of fixed) {
        if (seen.has(category)) continue;
        const [row] = await tx
          .insert(decisions)
          .values({
            versionId: input.versionId,
            category,
            title: `${category.replace(/_/g, " ")}: ${choice}`,
            context: "Fixed by the project owner as a hard constraint.",
            source: "user",
            recommended: choice,
            rationale: "Selected by the project owner.",
          })
          .returning({ id: decisions.id });
        await tx
          .insert(decisionOptions)
          .values({ decisionId: row!.id, position: 0, ...userOption(choice), recommended: true });
      }
      await tx
        .update(architectureVersions)
        .set({ status: "draft", summary: out.summary, openRisks: risks, completedAt: sql`now()` })
        .where(eq(architectureVersions.id, input.versionId));
      await this.audit.append(tx, {
        orgId: input.orgId,
        actor: { type: "system", id: "architecture" },
        action: "architecture.proposed",
        subject: { type: "architecture_version", id: input.versionId },
        payload: {
          projectId: input.projectId,
          number: version.number,
          decisions: seen.size,
          openRisks: risks.length,
        },
      });
    });
  }

  async fail(args: { input: ArchitectureInput; reason: string }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(architectureVersions)
        .set({ status: "failed", error: args.reason.slice(0, 2000), completedAt: sql`now()` })
        .where(
          and(
            eq(architectureVersions.id, args.input.versionId),
            eq(architectureVersions.status, "generating"),
          ),
        )
        .returning({ id: architectureVersions.id });
      if (updated.length === 0) return;
      await this.audit.append(tx, {
        orgId: args.input.orgId,
        actor: { type: "system", id: "architecture" },
        action: "architecture.failed",
        subject: { type: "architecture_version", id: args.input.versionId },
        payload: { projectId: args.input.projectId, reason: args.reason.slice(0, 300) },
      });
    });
  }
}

function userOption(technology: string): ConsolidatedOption {
  return {
    technology,
    summary: "Fixed by the project owner.",
    advantages: [],
    disadvantages: [],
    scalability: "Not evaluated: owner's choice.",
    performance: "Not evaluated: owner's choice.",
    security: "Not evaluated: owner's choice.",
    operationalComplexity: "medium",
    cost: "Not evaluated: owner's choice.",
    compatibility: "Other decisions are built around it.",
  };
}
