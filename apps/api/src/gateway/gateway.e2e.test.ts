import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startTestApp } from "../test/test-app.js";
import type { BudgetLimits } from "./budget.js";
import {
  FakeProvider,
  ProviderError,
  type ProviderRequest,
  type ProviderResponse,
} from "./provider.js";
import { RunTokens } from "./run-token.js";

// Signing secrets are generated per test run; none is ever committed.
const SECRET = randomBytes(32).toString("hex");
const MSG = [{ role: "user" as const, content: "Summarise the requirements." }];

const reply = (inputTokens: number, outputTokens: number): ProviderResponse => ({
  content: [{ type: "text", text: "ok" }],
  stopReason: "end_turn",
  usage: { inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 },
});
/** Worst case: the model writes every token it is allowed (input = the fake's exact count). */
const counter = new FakeProvider();
const usesAll = async (req: ProviderRequest) =>
  reply(await counter.countTokens(req), req.maxTokens);

async function setup(limits: BudgetLimits) {
  const provider = new FakeProvider();
  const tokens = new RunTokens(SECRET);
  const app = await startTestApp({
    modelProvider: provider,
    budgetLimits: limits,
    runTokens: tokens,
  });
  const owner = await app.token("auth0|owner", { email: "owner@example.com" });
  await app.call("GET", "/me", { token: owner });
  const orgId: string = (
    await app.call("POST", "/orgs", { token: owner, body: { name: "A", slug: "org-a" } })
  ).body.id;
  const withToken = (token: string | null, body: unknown) =>
    app.callWithHeaders("POST", "/gateway/messages", {
      headers: token ? { "x-aiem-run-token": token } : {},
      body,
    });
  const call = async (runId: string, body: Record<string, unknown>, ticketId?: string) =>
    withToken(await tokens.mint({ orgId, runId, ticketId }), { messages: MSG, ...body });
  const ledger = async (where: string) =>
    (
      await app.pglite.query<{ v: number }>(
        `select coalesce(sum(cost_usd), 0)::float8 as v from gateway.model_invocations where ${where}`,
      )
    ).rows[0]!.v;
  return { app, provider, owner, orgId, call, withToken, ledger };
}

describe("model gateway", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => {
    t = await setup({ monthlyUsd: 10, perRunUsd: 1, perTicketUsd: 5 });
  }, 60_000);
  afterAll(async () => {
    await t?.app.close();
  });
  beforeEach(() => t.provider.reset());

  it("refuses calls without a valid run token", async () => {
    const body = { model: "anthropic/claude-haiku-5-5", messages: MSG, maxTokens: 2000 };
    expect((await t.withToken(null, body)).status).toBe(401);
    const forged = await new RunTokens(randomBytes(32).toString("hex")).mint({
      orgId: t.orgId,
      runId: "r",
    });
    expect((await t.withToken(forged, body)).status).toBe(401);
  });

  it("calls the model, records tokens and cost, and shows it in the cost view", async () => {
    t.provider.enqueue(reply(10_000, 2_000));
    const res = await t.call("run-1", {
      model: "anthropic/claude-opus-5-5",
      maxTokens: 4000,
      effort: "high",
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      model: "anthropic/claude-opus-5-5",
      live: false,
      attempts: 1,
      fittedToBudget: false,
    });
    expect(res.body.costUsd).toBeCloseTo(10_000 * 4e-6 + 2_000 * 20e-6);
    expect(t.provider.calls.at(-1)).toMatchObject({
      modelId: "claude-opus-5-5",
      maxTokens: 4000,
      effort: "high",
    });

    const costs = await t.app.call("GET", `/orgs/${t.orgId}/costs`, { token: t.owner });
    expect(costs.status).toBe(200);
    expect(costs.body).toMatchObject({
      calls: 1,
      live: false,
      limits: { monthlyUsd: 10, perRunUsd: 1, perTicketUsd: 5 },
    });
    expect(costs.body.spentUsd).toBeCloseTo(0.08);
    expect(costs.body.byModel[0]).toMatchObject({ model: "anthropic/claude-opus-5-5", calls: 1 });
  });

  it("fits max_tokens to the run budget instead of risking an overspend", async () => {
    // US$1 per run; Fable output is $40 per million tokens, so under 25K output tokens fit.
    t.provider.enqueue(reply(100, 100));
    const res = await t.call("run-2", { model: "anthropic/claude-fable-5-2", maxTokens: 128_000 });
    expect(res.status).toBe(200);
    expect(res.body.fittedToBudget).toBe(true);
    expect(res.body.maxTokens).toBeGreaterThan(20_000);
    expect(res.body.maxTokens).toBeLessThan(25_000);
  });

  it("never lets a run spend more than US$1, even when the model uses every token", async () => {
    let status = 200;
    let calls = 0;
    while (status === 200 && calls < 20) {
      t.provider.enqueue(usesAll);
      const res = await t.call("run-3", { model: "anthropic/claude-opus-5-5", maxTokens: 45_000 });
      status = res.status;
      calls++;
      if (status !== 200) expect(res.body).toMatchObject({ code: "budget_exceeded", limit: "run" });
    }
    expect(status).toBe(402);
    expect(await t.ledger("run_id = 'run-3'")).toBeLessThanOrEqual(1);
    // Another run still has its own budget.
    expect(
      (await t.call("run-4", { model: "anthropic/claude-haiku-5-5", maxTokens: 2000 })).status,
    ).toBe(200);
  });

  it("never lets a ticket spend more than US$5 across its runs", async () => {
    let last = { status: 200, body: {} as Record<string, unknown> };
    for (let i = 0; i < 20 && last.status === 200; i++) {
      t.provider.enqueue(usesAll);
      last = await t.call(
        `t-run-${i}`,
        { model: "anthropic/claude-opus-5-5", maxTokens: 45_000 },
        "T-1",
      );
    }
    expect(last.body).toMatchObject({ code: "budget_exceeded", limit: "ticket" });
    expect(await t.ledger("ticket_id = 'T-1'")).toBeLessThanOrEqual(5);
  });

  it("retries transient failures, then falls back to the next model, recording every attempt", async () => {
    t.provider.enqueue(
      new ProviderError("overloaded", true, 529),
      new ProviderError("overloaded", true, 529),
      new ProviderError("overloaded", true, 529),
      reply(1_000, 500),
    );
    const res = await t.call("run-5", {
      model: "anthropic/claude-sonnet-5-5",
      fallbacks: ["anthropic/claude-opus-5-5"],
      maxTokens: 2000,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ model: "anthropic/claude-opus-5-5", attempts: 4 });
    const rows = (
      await t.app.pglite.query<{ status: string }>(
        "select status from gateway.model_invocations where run_id = 'run-5' order by created_at, id",
      )
    ).rows;
    expect(rows.map((r) => r.status)).toEqual(["failed", "failed", "failed", "completed"]);
  });

  it("does not retry a request the provider rejects", async () => {
    t.provider.enqueue(new ProviderError("invalid request", false, 400));
    const res = await t.call("run-6", { model: "anthropic/claude-haiku-5-5", maxTokens: 2000 });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe("provider_rejected");
  });

  it("refuses models that aren't active in the registry", async () => {
    const res = await t.call("run-7", { model: "anthropic/not-a-model", maxTokens: 2000 });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("all_models_failed");
  });

  it("raises each budget alert once and puts it in the audit log", async () => {
    // Spent so far: about $0.08 + $1 (run-3) + $5 (ticket) + small calls, i.e. past 50%.
    const audit = await t.app.call("GET", `/orgs/${t.orgId}/audit?limit=200`, { token: t.owner });
    const pcts = audit.body
      .filter((e: { action: string }) => e.action === "budget.threshold_reached")
      .map((e: { payload: { thresholdPct: number } }) => e.payload.thresholdPct);
    expect(pcts).toEqual([50]);
  });
});

describe("monthly cap", () => {
  it("never lets the organisation spend more than its monthly budget", async () => {
    const t = await setup({ monthlyUsd: 2, perRunUsd: 1, perTicketUsd: 5 });
    try {
      let last = { status: 200, body: {} as Record<string, unknown> };
      for (let i = 0; i < 20 && last.status === 200; i++) {
        t.provider.enqueue(usesAll);
        last = await t.call(`m-${i}`, { model: "anthropic/claude-opus-5-5", maxTokens: 45_000 });
      }
      expect(last.body).toMatchObject({ code: "budget_exceeded", limit: "monthly" });
      expect(await t.ledger("true")).toBeLessThanOrEqual(2);
      const audit = await t.app.call("GET", `/orgs/${t.orgId}/audit?limit=200`, { token: t.owner });
      const pcts = audit.body
        .filter((e: { action: string }) => e.action === "budget.threshold_reached")
        .map((e: { payload: { thresholdPct: number } }) => e.payload.thresholdPct)
        .sort((a: number, b: number) => a - b);
      // The refused call is the moment the cap is reached: 100% fires too (MB-2).
      expect(pcts).toEqual([50, 80, 100]);
      // 80% and 100% notify the owner, once each; 50% stays in the audit log.
      const box = (await t.app.call("GET", "/me/notifications", { token: t.owner })).body;
      const budget = box.items.filter((i: { kind: string }) => i.kind === "budget_threshold");
      expect(budget.map((i: { title: string }) => i.title).sort()).toEqual([
        "Budget: 80% of US$2.00 used",
        "Budget: monthly cap of US$2.00 reached",
      ]);
      expect(budget[0].link).toBe(`/orgs/${t.orgId}/costs`);
      // More refusals do not repeat them.
      t.provider.enqueue(usesAll);
      await t.call("m-again", { model: "anthropic/claude-opus-5-5", maxTokens: 45_000 });
      const again = (await t.app.call("GET", "/me/notifications", { token: t.owner })).body;
      expect(
        again.items.filter((i: { kind: string }) => i.kind === "budget_threshold"),
      ).toHaveLength(2);
      const costs = (await t.app.call("GET", `/orgs/${t.orgId}/costs`, { token: t.owner })).body;
      expect(costs.alerts.map((a: { thresholdPct: number }) => a.thresholdPct)).toEqual([
        50, 80, 100,
      ]);
    } finally {
      await t.app.close();
    }
  }, 60_000);

  it("parallel calls cannot overspend together", async () => {
    const t = await setup({ monthlyUsd: 1, perRunUsd: 1, perTicketUsd: 1 });
    t.provider.fallbackReply = usesAll;
    try {
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          t.call(`p-${i}`, { model: "anthropic/claude-opus-5-5", maxTokens: 45_000 }),
        ),
      );
      expect(results.some((r) => r.status === 402)).toBe(true);
      expect(await t.ledger("true")).toBeLessThanOrEqual(1);
    } finally {
      await t.app.close();
    }
  }, 60_000);
});
