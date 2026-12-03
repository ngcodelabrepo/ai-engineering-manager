import Anthropic from "@anthropic-ai/sdk";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestApp } from "../test/test-app.js";
import { FakeProvider, ProviderError, type RawRequest, type StreamEvent } from "./provider.js";
import { RunTokens } from "./run-token.js";

const SECRET = randomBytes(32).toString("hex");
const SONNET = "anthropic/claude-sonnet-5-5";
const OPUS = "anthropic/claude-opus-5-5";

/** Records the raw bodies the gateway sends upstream. */
class RecordingFake extends FakeProvider {
  readonly raws: RawRequest[] = [];
  breakStream = false;
  override async *streamRaw(req: RawRequest): AsyncIterable<StreamEvent> {
    this.raws.push(req);
    if (this.breakStream) {
      this.breakStream = false;
      yield {
        type: "message_start",
        message: {
          id: "m",
          type: "message",
          role: "assistant",
          content: [],
          usage: { input_tokens: 5000, output_tokens: 1 },
        },
      };
      throw new ProviderError("connection reset", true, 500);
    }
    yield* super.streamRaw(req);
  }
  override async sendRaw(req: RawRequest) {
    this.raws.push(req);
    return super.sendRaw(req);
  }
}

describe("Anthropic-compatible gateway for agent SDKs", () => {
  const provider = new RecordingFake();
  const tokens = new RunTokens(SECRET);
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let orgId: string;
  const client = (token: string) =>
    new Anthropic({ apiKey: token, baseURL: `${app.base}/gateway/anthropic`, maxRetries: 0 });
  const ledger = async (runId: string) =>
    (
      await app.pglite.query<{ n: number; usd: number; status: string }>(
        `select count(*)::int as n, coalesce(sum(cost_usd),0)::float8 as usd, max(status) as status
           from gateway.model_invocations where run_id = $1`,
        [runId],
      )
    ).rows[0]!;

  beforeAll(async () => {
    app = await startTestApp({
      modelProvider: provider,
      runTokens: tokens,
      budgetLimits: { monthlyUsd: 10, perRunUsd: 1, perTicketUsd: 5 },
    });
    const owner = await app.token("auth0|owner", { email: "owner@example.com" });
    await app.call("GET", "/me", { token: owner });
    orgId = (await app.call("POST", "/orgs", { token: owner, body: { name: "A", slug: "org-a" } }))
      .body.id;
  }, 60_000);
  afterAll(async () => {
    await app?.close();
  });

  const mint = (runId: string, extra: Partial<Parameters<RunTokens["mint"]>[0]> = {}) =>
    tokens.mint({ orgId, runId, models: [SONNET, OPUS], effort: "high", ...extra });

  it("streams with the allocated model, whatever the agent asked for, and records the cost", async () => {
    provider.enqueue({
      content: [
        { type: "text", text: "Reading the file." },
        { type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "src/index.ts" } },
      ],
      stopReason: "tool_use",
      usage: { inputTokens: 1200, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0 },
    });
    const msg = await client(await mint("run-stream"))
      .messages.stream({
        model: "claude-opus-5-5",
        max_tokens: 8000,
        messages: [{ role: "user", content: "Implement T-1" }],
        tools: [
          { name: "Read", description: "read", input_schema: { type: "object", properties: {} } },
          { type: "web_search_20250305", name: "web_search" } as unknown as Anthropic.Tool,
        ],
      })
      .finalMessage();
    expect(msg.model).toBe(SONNET);
    expect(msg.stop_reason).toBe("tool_use");
    expect(msg.content[1]).toMatchObject({
      type: "tool_use",
      name: "Read",
      input: { file_path: "src/index.ts" },
    });

    const sent = provider.raws.at(-1)!;
    expect(sent.modelId).toBe("claude-sonnet-5-5");
    // Server-side tools would reach the internet around the sandbox: removed.
    expect((sent.body.tools as { name: string }[]).map((t) => t.name)).toEqual(["Read"]);
    expect(sent.body.output_config).toEqual({ effort: "high" });
    expect(sent.body.model).toBeUndefined();

    const row = await ledger("run-stream");
    expect(row).toMatchObject({ n: 1, status: "completed" });
    expect(row.usd).toBeCloseTo((1200 * 2 + 40 * 10) / 1e6, 8);
  });

  it("answers non-streaming requests and counts tokens", async () => {
    const c = client(await mint("run-plain"));
    const msg = await c.messages.create({
      model: "anything",
      max_tokens: 1000,
      messages: [{ role: "user", content: "hi" }],
    });
    expect(msg.model).toBe(SONNET);
    expect(msg.content[0]).toMatchObject({ type: "text" });
    const count = await c.messages.countTokens({
      model: "anything",
      messages: [{ role: "user", content: "hello" }],
    });
    expect(count.input_tokens).toBeGreaterThan(0);
  });

  it("refuses bad tokens, tokens without an allocation, and other endpoints", async () => {
    await expect(
      client("not-a-token").messages.create({
        model: "x",
        max_tokens: 10,
        messages: [{ role: "user", content: "x" }],
      }),
    ).rejects.toBeInstanceOf(Anthropic.AuthenticationError);
    const noModels = await tokens.mint({ orgId, runId: "run-none" });
    await expect(
      client(noModels).messages.create({
        model: "x",
        max_tokens: 10,
        messages: [{ role: "user", content: "x" }],
      }),
    ).rejects.toBeInstanceOf(Anthropic.PermissionDeniedError);
    const models = await fetch(`${app.base}/gateway/anthropic/v1/models`, {
      headers: { "x-api-key": await mint("run-x") },
    });
    expect(models.status).toBe(404);
  });

  it("stops the agent with a permission error once the run budget is spent", async () => {
    const token = await mint("run-broke");
    // Spend the whole $1 run budget with one expensive answer.
    provider.enqueue({
      content: [{ type: "text", text: "x" }],
      stopReason: "end_turn",
      usage: { inputTokens: 0, outputTokens: 99_000, cacheReadTokens: 0, cacheWriteTokens: 0 },
    });
    await client(token).messages.create({
      model: "x",
      max_tokens: 20_000,
      messages: [{ role: "user", content: "go" }],
    });
    const err = await client(token)
      .messages.create({
        model: "x",
        max_tokens: 8000,
        messages: [{ role: "user", content: "more" }],
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Anthropic.PermissionDeniedError);
    expect(String((err as Error).message)).toMatch(/budget_exceeded/);
  });

  it("charges tokens already produced when a stream breaks, without retrying it", async () => {
    provider.breakStream = true;
    const before = provider.raws.length;
    const err = await client(await mint("run-broken"))
      .messages.stream({
        model: "x",
        max_tokens: 4000,
        messages: [{ role: "user", content: "go" }],
      })
      .finalMessage()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(provider.raws.length - before).toBe(1);
    const row = await ledger("run-broken");
    expect(row.n).toBe(1);
    expect(row.usd).toBeCloseTo((5000 * 2 + 1 * 10) / 1e6, 8);
  });

  it("accepts multi-megabyte conversations", async () => {
    // Over 1 MB (the default JSON limit is 100 kB), and still inside the $1 run budget.
    const big = "x".repeat(1536 * 1024);
    const msg = await client(await mint("run-big")).messages.create({
      model: "x",
      max_tokens: 100,
      messages: [{ role: "user", content: big }],
    });
    expect(msg.type).toBe("message");
  });
});
