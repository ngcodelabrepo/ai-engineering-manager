import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
} from "@nestjs/common";
import { Ajv, type ValidateFunction } from "ajv";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { AllocationService } from "../allocation/allocation.service.js";
import type { AllocationInput } from "../allocation/rules.js";
import { canonicalJson } from "../audit/hash.js";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { BudgetExceededError, GatewayService } from "../gateway/gateway.service.js";
import { modelInvocations } from "../gateway/gateway.schema.js";
import { worstCase, estimatePromptTokens } from "../gateway/pricing.js";
import { ModelsService } from "../models/models.service.js";
import {
  agentRoles,
  agentRoleVersions,
  agentRuns,
  type AgentRoleVersionRow,
  type AgentRunRow,
} from "./agents.schema.js";
import { ROLE_DEFINITIONS, type RoleDefinition } from "./roles/index.js";

/** Attempts per run: one retry, at higher effort, when the answer doesn't match the schema. */
export const MAX_RUN_ATTEMPTS = 2;

export interface RunContext {
  orgId: string;
  projectId?: string;
  ticketId?: string;
  userId?: string;
  /**
   * Workflow step key. A finished run with this key is returned instead of starting a new one;
   * an unfinished one was abandoned by a crashed attempt and is closed as failed.
   */
  idempotencyKey?: string;
  /**
   * Extra allocation input for this run, e.g. the implementer's tier for a code review
   * (the reviewer is then allocated one tier higher).
   */
  allocation?: Partial<
    Pick<AllocationInput, "complexity" | "implementerTier" | "securitySensitive" | "criticalPath">
  >;
}

export class InvalidOutputError extends Error {}

/**
 * Reasoning-run executor (plan doc, Section 3): one role, one task. Asks the allocation
 * service for a model, calls it through the gateway with the role's JSON Schema, validates the
 * answer, retries once at higher effort, and records model, cost and outcome on the run.
 */
@Injectable()
export class AgentsService implements OnApplicationBootstrap {
  private readonly log = new Logger("AgentsService");
  private readonly ajv = new Ajv({ allErrors: true, strict: false });
  private readonly validators = new Map<string, ValidateFunction>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AllocationService) private readonly allocation: AllocationService,
    @Inject(GatewayService) private readonly gateway: GatewayService,
    @Inject(ModelsService) private readonly models: ModelsService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.seedRoles();
  }

  /** Stores each role definition; a changed definition becomes a new version. Idempotent. */
  async seedRoles(defs: RoleDefinition[] = ROLE_DEFINITIONS): Promise<void> {
    for (const def of defs) {
      const [role] = await this.db
        .insert(agentRoles)
        .values({ key: def.key, name: def.name, description: def.description })
        .onConflictDoUpdate({
          target: agentRoles.key,
          set: { name: def.name, description: def.description },
        })
        .returning();
      const contentHash = createHash("sha256")
        .update(
          canonicalJson({
            systemPrompt: def.systemPrompt,
            responsibility: def.responsibility,
            outputSchema: def.outputSchema,
            maxTokens: def.maxTokens,
            tools: def.tools ?? [],
          }),
        )
        .digest("hex");
      await this.db.transaction(async (tx) => {
        const [existing] = await tx
          .select({ id: agentRoleVersions.id })
          .from(agentRoleVersions)
          .where(
            and(
              eq(agentRoleVersions.roleId, role!.id),
              eq(agentRoleVersions.contentHash, contentHash),
            ),
          );
        if (existing) return;
        const [latest] = await tx
          .select({ v: sql<number>`coalesce(max(${agentRoleVersions.version}), 0)::int` })
          .from(agentRoleVersions)
          .where(eq(agentRoleVersions.roleId, role!.id));
        await tx.insert(agentRoleVersions).values({
          roleId: role!.id,
          version: (latest?.v ?? 0) + 1,
          contentHash,
          systemPrompt: def.systemPrompt,
          responsibility: def.responsibility,
          outputSchema: def.outputSchema,
          maxTokens: def.maxTokens,
          tools: def.tools ?? [],
        });
      });
    }
  }

  async latestVersion(roleKey: string): Promise<AgentRoleVersionRow> {
    const [row] = await this.db
      .select({ v: agentRoleVersions })
      .from(agentRoleVersions)
      .innerJoin(agentRoles, eq(agentRoles.id, agentRoleVersions.roleId))
      .where(eq(agentRoles.key, roleKey))
      .orderBy(desc(agentRoleVersions.version))
      .limit(1);
    if (!row) throw new NotFoundException(`unknown agent role ${roleKey}`);
    return row.v;
  }

  /** Worst-case cost of one attempt, for the confirmation step before real calls. */
  async estimate(orgId: string, roleKey: string, input: Record<string, unknown>) {
    const version = await this.latestVersion(roleKey);
    const alloc = await this.allocation.preview(orgId, {
      responsibility: version.responsibility as never,
    });
    const model = await this.models.getModel(alloc.model);
    const promptTokens = estimatePromptTokens(
      version.systemPrompt.length +
        JSON.stringify(input).length +
        JSON.stringify(version.outputSchema).length,
    );
    const { inputUsd, outputPerToken } = worstCase(model!.pricing, promptTokens);
    return {
      model: alloc.model,
      effort: alloc.effort,
      live: this.gateway.live,
      maxUsdPerAttempt: Number((inputUsd + version.maxTokens * outputPerToken).toFixed(4)),
      maxAttempts: MAX_RUN_ATTEMPTS,
    };
  }

  /**
   * Creates a run and executes it in the background. `done` settles when the run finishes
   * (tests await it; the HTTP API returns immediately and clients poll the run).
   */
  async start(
    roleKey: string,
    input: Record<string, unknown>,
    ctx: RunContext,
  ): Promise<{ run: AgentRunRow; done: Promise<AgentRunRow> }> {
    const version = await this.latestVersion(roleKey);
    if (ctx.idempotencyKey) {
      const [prior] = await this.db
        .select()
        .from(agentRuns)
        .where(eq(agentRuns.idempotencyKey, ctx.idempotencyKey));
      if (prior?.status === "succeeded") return { run: prior, done: Promise.resolve(prior) };
      if (prior) {
        await this.db
          .update(agentRuns)
          .set({
            idempotencyKey: null,
            ...(prior.status === "failed"
              ? {}
              : {
                  status: "failed",
                  error: "abandoned: the workflow step was retried",
                  finishedAt: sql`now()`,
                }),
          })
          .where(eq(agentRuns.id, prior.id));
      }
    }
    if (ctx.projectId) {
      // One active run of a role per ticket when the run is about a ticket, else per project.
      const [active] = await this.db
        .select({ id: agentRuns.id })
        .from(agentRuns)
        .where(
          and(
            ctx.ticketId
              ? eq(agentRuns.ticketId, ctx.ticketId)
              : eq(agentRuns.projectId, ctx.projectId),
            eq(agentRuns.roleVersionId, version.id),
            inArray(agentRuns.status, ["queued", "running"]),
          ),
        );
      if (active) throw new ConflictException({ code: "already_running", runId: active.id });
    }
    const [run] = await this.db
      .insert(agentRuns)
      .values({
        orgId: ctx.orgId,
        projectId: ctx.projectId,
        ticketId: ctx.ticketId,
        roleVersionId: version.id,
        input,
        createdBy: ctx.userId,
        idempotencyKey: ctx.idempotencyKey,
      })
      .returning();
    const done = this.execute(run!, version, ctx.allocation).catch((err: unknown) => {
      this.log.error(`run ${run!.id} crashed: ${String(err)}`);
      return this.finish(run!.id, ctx, "failed", { error: `internal error: ${String(err)}` });
    });
    return { run: run!, done };
  }

  private validator(version: AgentRoleVersionRow): ValidateFunction {
    let v = this.validators.get(version.id);
    if (!v) {
      v = this.ajv.compile(version.outputSchema);
      this.validators.set(version.id, v);
    }
    return v;
  }

  private async execute(
    run: AgentRunRow,
    version: AgentRoleVersionRow,
    hints: RunContext["allocation"] = {},
  ): Promise<AgentRunRow> {
    const ctx: RunContext = {
      orgId: run.orgId,
      projectId: run.projectId ?? undefined,
      ticketId: run.ticketId ?? undefined,
      userId: run.createdBy ?? undefined,
    };
    await this.db
      .update(agentRuns)
      .set({ status: "running", startedAt: sql`now()` })
      .where(eq(agentRuns.id, run.id));

    const problems: string[] = [];
    for (let attempt = 1; attempt <= MAX_RUN_ATTEMPTS; attempt++) {
      const alloc = await this.allocation.allocate(
        run.orgId,
        { ...hints, responsibility: version.responsibility as never, attempt },
        { type: "agent_run", id: run.id },
      );
      await this.db
        .update(agentRuns)
        .set({
          attempts: attempt,
          model: alloc.model,
          effort: alloc.effort,
          allocationId: alloc.id,
        })
        .where(eq(agentRuns.id, run.id));
      try {
        const res = await this.gateway.call(
          { orgId: run.orgId, runId: run.id, ticketId: run.ticketId ?? undefined },
          {
            model: alloc.model,
            fallbacks: alloc.fallbacks,
            effort: alloc.effort,
            system: version.systemPrompt,
            messages: [{ role: "user", content: JSON.stringify(run.input, null, 2) }],
            maxTokens: version.maxTokens,
            jsonSchema: version.outputSchema,
          },
        );
        const output = this.parse(version, res.content, res.stopReason);
        return await this.finish(run.id, ctx, "succeeded", { output });
      } catch (err) {
        if (err instanceof BudgetExceededError) {
          const body = err.getResponse() as { message: string };
          return this.finish(run.id, ctx, "failed", { error: body.message });
        }
        if (err instanceof InvalidOutputError) {
          problems.push(`attempt ${attempt}: ${err.message}`);
          continue;
        }
        const message =
          err instanceof Error && "getResponse" in err
            ? JSON.stringify((err as { getResponse(): unknown }).getResponse())
            : String(err);
        return this.finish(run.id, ctx, "failed", { error: message.slice(0, 2000) });
      }
    }
    return this.finish(run.id, ctx, "failed", {
      error:
        `answer did not match the required format after ${MAX_RUN_ATTEMPTS} attempts: ${problems.join("; ")}`.slice(
          0,
          2000,
        ),
    });
  }

  private parse(
    version: AgentRoleVersionRow,
    content: Array<Record<string, unknown>>,
    stopReason: string | null,
  ): Record<string, unknown> {
    if (stopReason === "max_tokens")
      throw new InvalidOutputError("answer was cut off at max_tokens");
    const text = content
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text as string)
      .join("");
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new InvalidOutputError("answer was not valid JSON");
    }
    const validate = this.validator(version);
    if (!validate(value)) {
      const detail = (validate.errors ?? [])
        .slice(0, 5)
        .map((e) => `${e.instancePath || "/"} ${e.message}`)
        .join(", ");
      throw new InvalidOutputError(`answer did not match the schema (${detail})`);
    }
    return value as Record<string, unknown>;
  }

  private async finish(
    runId: string,
    ctx: RunContext,
    status: "succeeded" | "failed",
    result: { output?: Record<string, unknown>; error?: string },
  ): Promise<AgentRunRow> {
    const [cost] = await this.db
      .select({ v: sql<number>`coalesce(sum(${modelInvocations.costUsd}), 0)::float8` })
      .from(modelInvocations)
      .where(eq(modelInvocations.runId, runId));
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(agentRuns)
        .set({
          status,
          output: result.output ?? null,
          error: result.error ?? null,
          costUsd: Number(cost?.v ?? 0),
          finishedAt: sql`now()`,
        })
        .where(eq(agentRuns.id, runId))
        .returning();
      await this.audit.append(tx, {
        orgId: ctx.orgId,
        actor: ctx.userId ? { type: "user", id: ctx.userId } : { type: "system", id: "agents" },
        action: status === "succeeded" ? "agent_run.succeeded" : "agent_run.failed",
        subject: { type: "agent_run", id: runId },
        payload: {
          projectId: ctx.projectId ?? null,
          model: row!.model,
          attempts: row!.attempts,
          costUsd: row!.costUsd,
          ...(result.error ? { error: result.error.slice(0, 300) } : {}),
        },
      });
      return row!;
    });
  }

  async getRun(orgId: string, runId: string) {
    const [row] = await this.db
      .select({ run: agentRuns, roleKey: agentRoles.key, roleVersion: agentRoleVersions.version })
      .from(agentRuns)
      .innerJoin(agentRoleVersions, eq(agentRoleVersions.id, agentRuns.roleVersionId))
      .innerJoin(agentRoles, eq(agentRoles.id, agentRoleVersions.roleId))
      .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId)));
    if (!row) throw new NotFoundException("run not found");
    return { ...row.run, role: row.roleKey, roleVersion: row.roleVersion };
  }

  async listForProject(orgId: string, projectId: string, limit = 20) {
    const rows = await this.db
      .select({ run: agentRuns, roleKey: agentRoles.key, roleVersion: agentRoleVersions.version })
      .from(agentRuns)
      .innerJoin(agentRoleVersions, eq(agentRoleVersions.id, agentRuns.roleVersionId))
      .innerJoin(agentRoles, eq(agentRoles.id, agentRoleVersions.roleId))
      .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.projectId, projectId)))
      .orderBy(desc(agentRuns.createdAt), desc(agentRuns.id))
      .limit(limit);
    return rows.map((r) => ({ ...r.run, role: r.roleKey, roleVersion: r.roleVersion }));
  }
}
