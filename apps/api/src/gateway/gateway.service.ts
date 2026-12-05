import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, gte, sql, type SQL } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { type ModelRow } from "../models/models.schema.js";
import { ModelsService, modelRef } from "../models/models.service.js";
import { ALERT_THRESHOLDS, MIN_OUTPUT_TOKENS, monthOf, type BudgetLimits } from "./budget.js";
import { agentRoles, agentRoleVersions, agentRuns } from "../agents/agents.schema.js";
import { ticketRuns } from "../execution/execution.schema.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { tickets } from "../planning/planning.schema.js";
import { projects } from "../projects/projects.schema.js";

function round6(n: number) {
  return Math.round(n * 1e6) / 1e6;
}

/** Thresholds that also notify (50% stays in the audit log only). */
const NOTIFY_THRESHOLDS = new Set<number>([80, 100]);
import { budgetAlerts, modelInvocations } from "./gateway.schema.js";
import { costOf, estimatePromptTokens, worstCase, type TokenUsage } from "./pricing.js";
import { usageOf, type StreamEvent } from "./provider.js";
import { ProviderError, type GatewayMessage, type ModelProvider } from "./provider.js";
import type { RunContext } from "./run-token.js";

export const MODEL_PROVIDER = Symbol("MODEL_PROVIDER");
export const BUDGET_LIMITS = Symbol("BUDGET_LIMITS");
export const GATEWAY_SLEEP = Symbol("GATEWAY_SLEEP");

/** Attempts per model before moving to the next fallback (spec Part 7.6: bounded retries). */
export const MAX_ATTEMPTS_PER_MODEL = 3;
/** A reservation older than this is treated as abandoned (process crashed mid-call). */
const STALE_RESERVATION_MS = 30 * 60 * 1000;

export interface GatewayRequest {
  /** "provider/model_id" from the allocation service; never chosen by the agent itself. */
  model: string;
  fallbacks?: string[];
  effort?: "low" | "medium" | "high" | "max";
  system?: string | Array<Record<string, unknown>>;
  messages: GatewayMessage[];
  maxTokens: number;
  jsonSchema?: Record<string, unknown>;
  tools?: Array<Record<string, unknown>>;
}

export interface GatewayResult {
  invocationId: string;
  model: string;
  live: boolean;
  content: Array<Record<string, unknown>>;
  stopReason: string | null;
  usage: TokenUsage;
  costUsd: number;
  /** max_tokens actually sent; lower than requested when fitted to the remaining budget. */
  maxTokens: number;
  fittedToBudget: boolean;
  attempts: number;
}

export type BudgetLimitName = "monthly" | "run" | "ticket";

export class BudgetExceededError extends HttpException {
  constructor(
    readonly limit: BudgetLimitName,
    readonly remainingUsd: number,
  ) {
    super(
      {
        code: "budget_exceeded",
        limit,
        remainingUsd: Math.max(0, Number(remainingUsd.toFixed(4))),
        message: `The ${limit} budget has too little left for this call. Raise the limit or wait.`,
      },
      HttpStatus.PAYMENT_REQUIRED,
    );
  }
}

/**
 * The Model Gateway (plan doc, Section 4): the only code that calls model providers.
 * Reserves the worst-case cost under a per-organisation lock, fits max_tokens to the budget
 * left, retries transient failures with backoff, falls back to the next model, settles the
 * real cost in the ledger and raises threshold alerts.
 */
@Injectable()
export class GatewayService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ModelsService) private readonly models: ModelsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MODEL_PROVIDER) private readonly provider: ModelProvider,
    @Inject(BUDGET_LIMITS) private readonly limits: BudgetLimits,
    @Inject(GATEWAY_SLEEP) private readonly sleep: (ms: number) => Promise<void>,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
  ) {}

  get live(): boolean {
    return this.provider.live;
  }

  async call(ctx: RunContext, req: GatewayRequest): Promise<GatewayResult> {
    if (!Number.isInteger(req.maxTokens) || req.maxTokens < 1) {
      throw new HttpException(
        { code: "invalid_request", message: "maxTokens must be a positive integer" },
        422,
      );
    }
    const refs = [req.model, ...(req.fallbacks ?? [])];
    const failures: string[] = [];
    let attempts = 0;

    for (const ref of refs) {
      const model = await this.models.getModel(ref);
      if (!model || model.status !== "active") {
        failures.push(`${ref}: not an active registry model`);
        continue;
      }
      for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_MODEL; attempt++) {
        attempts++;
        const providerReq = {
          modelId: model.modelId,
          system: req.system,
          messages: req.messages,
          maxTokens: req.maxTokens,
          effort: req.effort,
          jsonSchema: req.jsonSchema,
          tools: req.tools,
        };
        let promptTokens: number;
        try {
          promptTokens = await this.provider.countTokens(providerReq);
        } catch (err) {
          if (err instanceof ProviderError && err.retryable) {
            failures.push(`${ref} attempt ${attempt}: token count failed: ${err.message}`);
            if (attempt < MAX_ATTEMPTS_PER_MODEL) await this.sleep(1000 * 2 ** (attempt - 1));
            continue;
          }
          throw err;
        }
        const reservation = await this.reserve(ctx, model, req, attempts, promptTokens);
        const started = Date.now();
        try {
          const res = await this.provider.send({
            ...providerReq,
            maxTokens: reservation.maxTokens,
          });
          const costUsd = costOf(model.pricing, res.usage);
          await this.db
            .update(modelInvocations)
            .set({
              status: "completed",
              costUsd,
              inputTokens: res.usage.inputTokens,
              outputTokens: res.usage.outputTokens,
              cacheReadTokens: res.usage.cacheReadTokens,
              cacheWriteTokens: res.usage.cacheWriteTokens,
              latencyMs: Date.now() - started,
              stopReason: res.stopReason,
              completedAt: sql`now()`,
            })
            .where(eq(modelInvocations.id, reservation.id));
          await this.raiseAlerts(ctx.orgId);
          return {
            invocationId: reservation.id,
            model: ref,
            live: this.provider.live,
            content: res.content,
            stopReason: res.stopReason,
            usage: res.usage,
            costUsd,
            maxTokens: reservation.maxTokens,
            fittedToBudget: reservation.maxTokens < req.maxTokens,
            attempts,
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          await this.db
            .update(modelInvocations)
            .set({
              status: "failed",
              error: message.slice(0, 1000),
              latencyMs: Date.now() - started,
              completedAt: sql`now()`,
            })
            .where(eq(modelInvocations.id, reservation.id));
          if (!(err instanceof ProviderError)) throw err;
          if (!err.retryable) {
            throw new HttpException(
              {
                code: "provider_rejected",
                message: `${ref}: ${message}`,
                providerStatus: err.status,
              },
              HttpStatus.BAD_GATEWAY,
            );
          }
          failures.push(`${ref} attempt ${attempt}: ${message}`);
          if (attempt < MAX_ATTEMPTS_PER_MODEL) await this.sleep(1000 * 2 ** (attempt - 1));
        }
      }
    }
    throw new HttpException(
      { code: "all_models_failed", message: "Every model in the allocation failed", failures },
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }

  /**
   * Anthropic Messages API passthrough for agent SDKs in sandboxes (MA-10). The run token's
   * allocation decides the model; the budget is reserved, max_tokens fitted, server-side tools
   * removed, and the real cost settled from the response's usage, also for partial streams.
   * Retries and fallbacks happen only before the first byte reaches the client.
   */
  async anthropic(
    ctx: RunContext,
    body: Record<string, unknown>,
    opts: { betas?: string; signal?: AbortSignal; onEvent?: (ev: StreamEvent) => void },
  ): Promise<Record<string, unknown> | null> {
    const refs = ctx.models ?? [];
    if (!refs.length) {
      throw new HttpException(
        { code: "no_allocation", message: "This run token carries no model allocation." },
        HttpStatus.FORBIDDEN,
      );
    }
    const requested = Number(body.max_tokens);
    if (!Number.isInteger(requested) || requested < 1) {
      throw new HttpException(
        { code: "invalid_request", message: "max_tokens must be a positive integer" },
        400,
      );
    }
    const clean = sanitizeAnthropicBody(body, ctx.effort);
    const failures: string[] = [];
    let attempts = 0;

    for (const ref of refs) {
      const model = await this.models.getModel(ref);
      if (!model || model.status !== "active") {
        failures.push(`${ref}: not an active registry model`);
        continue;
      }
      for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_MODEL; attempt++) {
        attempts++;
        const raw = { modelId: model.modelId, body: clean, betas: opts.betas, signal: opts.signal };
        let promptTokens: number;
        try {
          promptTokens = await this.provider.countTokensRaw(raw);
        } catch (err) {
          if (err instanceof ProviderError && err.retryable) {
            failures.push(`${ref} attempt ${attempt}: token count failed: ${err.message}`);
            if (attempt < MAX_ATTEMPTS_PER_MODEL) await this.sleep(1000 * 2 ** (attempt - 1));
            continue;
          }
          throw providerRejected(ref, err);
        }
        const reservation = await this.reserve(
          ctx,
          model,
          { model: ref, messages: [], maxTokens: Math.min(requested, model.maxOutputTokens) },
          attempts,
          promptTokens,
        );
        const sent = fitThinking({ ...clean, max_tokens: reservation.maxTokens });
        const started = Date.now();
        let usage: TokenUsage | undefined;
        let streamed = false;
        let stopReason: string | null = null;
        try {
          let result: Record<string, unknown> | null = null;
          if (opts.onEvent) {
            for await (const ev of this.provider.streamRaw({ ...raw, body: sent })) {
              if (ev.type === "message_start") {
                usage = usageOf(
                  (ev.message as Record<string, unknown>)?.usage as Record<string, unknown>,
                );
              } else if (ev.type === "message_delta") {
                usage = usageOf(ev.usage as Record<string, unknown>, usage);
                stopReason =
                  ((ev.delta as Record<string, unknown>)?.stop_reason as string) ?? stopReason;
              }
              streamed = true;
              opts.onEvent(ev.type === "message_start" ? withModel(ev, ref) : ev);
            }
          } else {
            result = await this.provider.sendRaw({ ...raw, body: sent });
            usage = usageOf(result.usage as Record<string, unknown>);
            stopReason = (result.stop_reason as string) ?? null;
            result = { ...result, model: ref };
          }
          await this.settle(reservation.id, model, usage, started, stopReason, null);
          await this.raiseAlerts(ctx.orgId);
          return result;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          // Tokens already produced are spent even when the stream breaks.
          await this.settle(reservation.id, model, usage, started, null, message);
          if (streamed || !(err instanceof ProviderError) || !err.retryable) {
            if (err instanceof ProviderError) throw providerRejected(ref, err);
            throw err;
          }
          failures.push(`${ref} attempt ${attempt}: ${message}`);
          if (attempt < MAX_ATTEMPTS_PER_MODEL) await this.sleep(1000 * 2 ** (attempt - 1));
        }
      }
    }
    throw new HttpException(
      { code: "all_models_failed", message: "Every model in the allocation failed", failures },
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }

  /** Free token count for the run's model (no budget needed). */
  async anthropicCountTokens(ctx: RunContext, body: Record<string, unknown>, betas?: string) {
    const model = ctx.models?.length ? await this.models.getModel(ctx.models[0]!) : null;
    if (!model)
      throw new HttpException({ code: "no_allocation", message: "No model allocation." }, 403);
    return {
      input_tokens: await this.provider.countTokensRaw({
        modelId: model.modelId,
        body: sanitizeAnthropicBody(body, undefined),
        betas,
      }),
    };
  }

  private async settle(
    id: string,
    model: ModelRow,
    usage: TokenUsage | undefined,
    started: number,
    stopReason: string | null,
    error: string | null,
  ) {
    const spentSomething = Boolean(usage && (usage.inputTokens || usage.outputTokens));
    await this.db
      .update(modelInvocations)
      .set({
        status: error && !spentSomething ? "failed" : "completed",
        costUsd: usage ? costOf(model.pricing, usage) : 0,
        inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        cacheReadTokens: usage?.cacheReadTokens ?? 0,
        cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
        latencyMs: Date.now() - started,
        stopReason,
        ...(error ? { error: error.slice(0, 1000) } : {}),
        completedAt: sql`now()`,
      })
      .where(eq(modelInvocations.id, id));
  }

  /** Spent so far (completed calls + live reservations), for the month, the run and the ticket. */
  private async spent(tx: Pick<Db, "select">, ctx: RunContext, monthStart: Date) {
    const staleBefore = new Date(Date.now() - STALE_RESERVATION_MS);
    const amount = sql<number>`coalesce(sum(case
      when ${modelInvocations.status} = 'completed' then ${modelInvocations.costUsd}
      when ${modelInvocations.status} = 'reserved' and ${modelInvocations.createdAt} > ${staleBefore}
        then ${modelInvocations.reservedUsd}
      else 0 end), 0)::float8`;
    const sum = async (where: SQL | undefined) =>
      Number((await tx.select({ v: amount }).from(modelInvocations).where(where))[0]?.v ?? 0);
    return {
      monthly: await sum(
        and(eq(modelInvocations.orgId, ctx.orgId), gte(modelInvocations.createdAt, monthStart)),
      ),
      run: await sum(
        and(eq(modelInvocations.orgId, ctx.orgId), eq(modelInvocations.runId, ctx.runId)),
      ),
      ticket: ctx.ticketId
        ? await sum(
            and(eq(modelInvocations.orgId, ctx.orgId), eq(modelInvocations.ticketId, ctx.ticketId)),
          )
        : 0,
    };
  }

  /**
   * Reserves one attempt. A refusal by the monthly cap is the moment the cap is reached, even if
   * settled spend is still a little under it (the next call cannot fit): raise the 100% alert.
   */
  private async reserve(...args: Parameters<GatewayService["reserveOnce"]>) {
    try {
      return await this.reserveOnce(...args);
    } catch (err) {
      if (err instanceof BudgetExceededError && err.limit === "monthly") {
        await this.raiseAlerts(args[0].orgId, true);
      }
      throw err;
    }
  }

  /** Reserves the worst-case cost of one attempt; fits max_tokens to the tightest budget left. */
  private reserveOnce(
    ctx: RunContext,
    model: ModelRow,
    req: GatewayRequest,
    attempt: number,
    countedPromptTokens: number,
  ) {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"gateway:" + ctx.orgId}))`);
      const spent = await this.spent(tx, ctx, monthOf(new Date()).start);
      const remaining: Array<[BudgetLimitName, number]> = [
        ["monthly", this.limits.monthlyUsd - spent.monthly],
        ["run", this.limits.perRunUsd - spent.run],
      ];
      if (ctx.ticketId) remaining.push(["ticket", this.limits.perTicketUsd - spent.ticket]);
      const [limit, left] = remaining.reduce((a, b) => (b[1] < a[1] ? b : a));

      // Exact count from the provider, plus a margin for the structured-output schema, which
      // the counting endpoint does not take.
      const promptTokens =
        countedPromptTokens + estimatePromptTokens(JSON.stringify(req.jsonSchema ?? {}).length);
      const { inputUsd, outputPerToken } = worstCase(model.pricing, promptTokens);
      const affordable = Math.floor((left - inputUsd) / outputPerToken);
      if (affordable < MIN_OUTPUT_TOKENS) throw new BudgetExceededError(limit, left);

      const maxTokens = Math.min(req.maxTokens, affordable, model.maxOutputTokens);
      const [row] = await tx
        .insert(modelInvocations)
        .values({
          orgId: ctx.orgId,
          runId: ctx.runId,
          ticketId: ctx.ticketId,
          model: modelRef(model),
          attempt,
          maxTokens,
          reservedUsd: inputUsd + maxTokens * outputPerToken,
        })
        .returning({ id: modelInvocations.id });
      return { id: row!.id, maxTokens };
    });
  }

  /**
   * Records each crossed threshold once per month and puts it in the audit log; 80% and 100%
   * also notify the owner (MB-2). `capReached`: a call was just refused by the monthly cap.
   */
  private async raiseAlerts(orgId: string, capReached = false): Promise<void> {
    if (this.limits.monthlyUsd <= 0) return;
    const { key, start } = monthOf(new Date());
    const [row] = await this.db
      .select({ v: sql<number>`coalesce(sum(${modelInvocations.costUsd}), 0)::float8` })
      .from(modelInvocations)
      .where(and(eq(modelInvocations.orgId, orgId), gte(modelInvocations.createdAt, start)));
    const spentUsd = Number(row?.v ?? 0);
    for (const pct of ALERT_THRESHOLDS) {
      const reached =
        spentUsd >= (this.limits.monthlyUsd * pct) / 100 || (capReached && pct === 100);
      if (!reached) continue;
      let raised = false;
      await this.db.transaction(async (tx) => {
        const inserted = await tx
          .insert(budgetAlerts)
          .values({ orgId, month: key, thresholdPct: pct, spentUsd })
          .onConflictDoNothing()
          .returning();
        if (inserted.length === 0) return;
        raised = true;
        await this.audit.append(tx, {
          orgId,
          actor: { type: "system", id: "gateway" },
          action: "budget.threshold_reached",
          subject: { type: "budget", id: `${orgId}:${key}` },
          payload: { month: key, thresholdPct: pct, spentUsd, monthlyUsd: this.limits.monthlyUsd },
        });
      });
      if (raised && NOTIFY_THRESHOLDS.has(pct))
        await this.notifyThreshold(orgId, key, pct, spentUsd);
    }
  }

  private async notifyThreshold(orgId: string, month: string, pct: number, spentUsd: number) {
    const cap = `US$${this.limits.monthlyUsd.toFixed(2)}`;
    const spent = `US$${spentUsd.toFixed(2)}`;
    await this.notifications.notify({
      orgId,
      kind: "budget_threshold",
      title:
        pct >= 100 ? `Budget: monthly cap of ${cap} reached` : `Budget: ${pct}% of ${cap} used`,
      body:
        pct >= 100
          ? `${spent} spent on model calls in ${month}. New model calls are refused until next month or until the cap (AIEM_BUDGET_MONTHLY_USD) is raised.`
          : `${spent} of ${cap} spent on model calls in ${month}. Calls stop when the cap is reached.`,
      link: `/orgs/${orgId}/costs`,
      subject: { type: "budget", id: `${orgId}:${month}:${pct}` },
    });
  }

  /** Cost view for one organisation and month. */
  async costs(orgId: string, month?: string) {
    const start = month ? new Date(`${month}-01T00:00:00Z`) : monthOf(new Date()).start;
    if (Number.isNaN(start.getTime())) throw new HttpException("month must be YYYY-MM", 422);
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    const inMonth = and(
      eq(modelInvocations.orgId, orgId),
      gte(modelInvocations.createdAt, start),
      sql`${modelInvocations.createdAt} < ${end}`,
    );
    const usd = sql<number>`coalesce(sum(${modelInvocations.costUsd}), 0)::float8`;
    const calls = sql<number>`count(*) filter (where ${modelInvocations.status} = 'completed')::int`;
    const day = sql<string>`to_char(${modelInvocations.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`;

    const [total] = await this.db.select({ usd, calls }).from(modelInvocations).where(inMonth);
    const byDay = await this.db
      .select({ day, usd, calls })
      .from(modelInvocations)
      .where(inMonth)
      .groupBy(day)
      .orderBy(day);
    const byModel = await this.db
      .select({ model: modelInvocations.model, usd, calls })
      .from(modelInvocations)
      .where(inMonth)
      .groupBy(modelInvocations.model)
      .orderBy(desc(usd));
    const byTicket = await this.db
      .select({ ticketId: modelInvocations.ticketId, usd, calls })
      .from(modelInvocations)
      .where(and(inMonth, sql`${modelInvocations.ticketId} is not null`))
      .groupBy(modelInvocations.ticketId)
      .orderBy(desc(usd))
      .limit(20);
    const spentUsd = Number(total?.usd ?? 0);

    // Who spent it: an implementation or fix cycle runs under its ticket run (the ticket's
    // assigned role and project); architecture, planning and review run as agent runs (the
    // role's key and the run's project). Anything else is "unattributed".
    const projectExpr = sql<
      string | null
    >`coalesce(${ticketRuns.projectId}, ${agentRuns.projectId})`;
    // A ticket run's QA agent spends under "<ticket run id>:qa" (MB-4).
    const roleExpr = sql<string>`case when ${modelInvocations.runId} like '%:qa' then 'qa_engineer'
      else coalesce(${tickets.assignedRole}, ${agentRoles.key}, 'unattributed') end`;
    const attributed = await this.db
      .select({ projectId: projectExpr, role: roleExpr, usd, calls })
      .from(modelInvocations)
      .leftJoin(
        ticketRuns,
        sql`${ticketRuns.id}::text = split_part(${modelInvocations.runId}, ':', 1)`,
      )
      .leftJoin(tickets, eq(tickets.id, ticketRuns.ticketId))
      .leftJoin(agentRuns, sql`${agentRuns.id}::text = ${modelInvocations.runId}`)
      .leftJoin(agentRoleVersions, eq(agentRoleVersions.id, agentRuns.roleVersionId))
      .leftJoin(agentRoles, eq(agentRoles.id, agentRoleVersions.roleId))
      .where(inMonth)
      .groupBy(projectExpr, roleExpr);
    const names = await this.db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(eq(projects.orgId, orgId));
    const sumBy = (key: (r: (typeof attributed)[number]) => string) => {
      const m = new Map<string, { usd: number; calls: number }>();
      for (const r of attributed) {
        const k = key(r);
        const e = m.get(k) ?? { usd: 0, calls: 0 };
        e.usd += Number(r.usd);
        e.calls += Number(r.calls);
        m.set(k, e);
      }
      return [...m.entries()]
        .map(([k, v]) => ({ key: k, usd: round6(v.usd), calls: v.calls }))
        .sort((a, b) => b.usd - a.usd);
    };
    const byProject = sumBy((r) => r.projectId ?? "unattributed").map((p) => ({
      projectId: p.key === "unattributed" ? null : p.key,
      name:
        p.key === "unattributed"
          ? "Not linked to a project"
          : (names.find((n) => n.id === p.key)?.name ?? "Deleted project"),
      usd: p.usd,
      calls: p.calls,
    }));
    const byRole = sumBy((r) => r.role).map((r) => ({ role: r.key, usd: r.usd, calls: r.calls }));

    // Reserved for calls still in flight: counted against the cap, not yet spent.
    const staleBefore = new Date(Date.now() - STALE_RESERVATION_MS);
    const [inFlight] = await this.db
      .select({ usd: sql<number>`coalesce(sum(${modelInvocations.reservedUsd}), 0)::float8` })
      .from(modelInvocations)
      .where(
        and(
          inMonth,
          eq(modelInvocations.status, "reserved"),
          sql`${modelInvocations.createdAt} > ${staleBefore}`,
        ),
      );
    const reservedUsd = Number(inFlight?.usd ?? 0);
    const alerts = await this.db
      .select({ thresholdPct: budgetAlerts.thresholdPct, createdAt: budgetAlerts.createdAt })
      .from(budgetAlerts)
      .where(
        and(eq(budgetAlerts.orgId, orgId), eq(budgetAlerts.month, start.toISOString().slice(0, 7))),
      )
      .orderBy(budgetAlerts.thresholdPct);
    return {
      month: start.toISOString().slice(0, 7),
      live: this.provider.live,
      limits: this.limits,
      spentUsd,
      reservedUsd,
      remainingUsd: Math.max(0, this.limits.monthlyUsd - spentUsd - reservedUsd),
      usedPct:
        this.limits.monthlyUsd > 0
          ? Math.round(((spentUsd + reservedUsd) / this.limits.monthlyUsd) * 1000) / 10
          : null,
      calls: Number(total?.calls ?? 0),
      alerts,
      byDay,
      byModel,
      byProject,
      byRole,
      byTicket,
    };
  }
}

/** Request fields the passthrough forwards. Everything else is dropped. */
const ANTHROPIC_FIELDS = new Set([
  "max_tokens",
  "messages",
  "system",
  "tools",
  "tool_choice",
  "temperature",
  "top_p",
  "top_k",
  "stop_sequences",
  "thinking",
  "output_config",
  "context_management",
]);

/**
 * Keeps only standard fields and client-side tools. Server-side tools (web search, web fetch,
 * code execution, MCP connectors) would let the model reach the internet from Anthropic's side,
 * around the sandbox's egress controls, so they are removed.
 */
export function sanitizeAnthropicBody(
  body: Record<string, unknown>,
  effort: RunContext["effort"],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) if (ANTHROPIC_FIELDS.has(k)) out[k] = v;
  if (Array.isArray(out.tools)) {
    out.tools = (out.tools as Array<Record<string, unknown>>).filter(
      (t) => t.type === undefined || t.type === "custom",
    );
    if ((out.tools as unknown[]).length === 0) {
      delete out.tools;
      delete out.tool_choice;
    }
  }
  if (effort) {
    const oc = (out.output_config ?? {}) as Record<string, unknown>;
    out.output_config = { ...oc, effort };
  }
  return out;
}

/** Keeps extended thinking inside a max_tokens that was lowered to fit the budget. */
function fitThinking(body: Record<string, unknown>): Record<string, unknown> {
  const t = body.thinking as { type?: string; budget_tokens?: number } | undefined;
  const max = body.max_tokens as number;
  if (t?.type === "enabled" && typeof t.budget_tokens === "number" && t.budget_tokens >= max) {
    if (max <= 1024) {
      const rest = { ...body };
      delete rest.thinking;
      return rest;
    }
    return { ...body, thinking: { ...t, budget_tokens: max - 1 } };
  }
  return body;
}

function withModel(ev: StreamEvent, ref: string): StreamEvent {
  return { ...ev, message: { ...(ev.message as Record<string, unknown>), model: ref } };
}

function providerRejected(ref: string, err: unknown) {
  const e = err as ProviderError;
  return new HttpException(
    { code: "provider_rejected", message: `${ref}: ${e.message}`, providerStatus: e.status },
    e.status && e.status < 500 ? e.status : HttpStatus.BAD_GATEWAY,
  );
}
