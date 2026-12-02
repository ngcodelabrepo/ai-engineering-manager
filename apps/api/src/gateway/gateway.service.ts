import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, gte, sql, type SQL } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { type ModelRow } from "../models/models.schema.js";
import { ModelsService, modelRef } from "../models/models.service.js";
import { ALERT_THRESHOLDS, MIN_OUTPUT_TOKENS, monthOf, type BudgetLimits } from "./budget.js";
import { budgetAlerts, modelInvocations } from "./gateway.schema.js";
import { costOf, estimatePromptTokens, worstCase, type TokenUsage } from "./pricing.js";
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

  /** Reserves the worst-case cost of one attempt; fits max_tokens to the tightest budget left. */
  private reserve(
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

  /** Records each crossed threshold once per month and puts it in the audit log. */
  private async raiseAlerts(orgId: string): Promise<void> {
    if (this.limits.monthlyUsd <= 0) return;
    const { key, start } = monthOf(new Date());
    const [row] = await this.db
      .select({ v: sql<number>`coalesce(sum(${modelInvocations.costUsd}), 0)::float8` })
      .from(modelInvocations)
      .where(and(eq(modelInvocations.orgId, orgId), gte(modelInvocations.createdAt, start)));
    const spentUsd = Number(row?.v ?? 0);
    for (const pct of ALERT_THRESHOLDS) {
      if (spentUsd < (this.limits.monthlyUsd * pct) / 100) continue;
      await this.db.transaction(async (tx) => {
        const inserted = await tx
          .insert(budgetAlerts)
          .values({ orgId, month: key, thresholdPct: pct, spentUsd })
          .onConflictDoNothing()
          .returning();
        if (inserted.length === 0) return;
        await this.audit.append(tx, {
          orgId,
          actor: { type: "system", id: "gateway" },
          action: "budget.threshold_reached",
          subject: { type: "budget", id: `${orgId}:${key}` },
          payload: { month: key, thresholdPct: pct, spentUsd, monthlyUsd: this.limits.monthlyUsd },
        });
      });
    }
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
    return {
      month: start.toISOString().slice(0, 7),
      live: this.provider.live,
      limits: this.limits,
      spentUsd,
      remainingUsd: Math.max(0, this.limits.monthlyUsd - spentUsd),
      calls: Number(total?.calls ?? 0),
      byDay,
      byModel,
      byTicket,
    };
  }
}
