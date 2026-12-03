import type { TokenUsage } from "./pricing.js";

/** A message in Anthropic Messages API shape (text blocks or strings). */
export interface GatewayMessage {
  role: "user" | "assistant";
  content: string | Array<Record<string, unknown>>;
}

export interface ProviderRequest {
  modelId: string;
  system?: string | Array<Record<string, unknown>>;
  messages: GatewayMessage[];
  maxTokens: number;
  effort?: "low" | "medium" | "high" | "max";
  /** JSON Schema for structured output (output_config.format). */
  jsonSchema?: Record<string, unknown>;
  tools?: Array<Record<string, unknown>>;
}

export interface ProviderResponse {
  content: Array<Record<string, unknown>>;
  stopReason: string | null;
  usage: TokenUsage;
}

/** Thrown by providers. `retryable` failures (rate limits, overload, 5xx, network) are retried. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
  }
}

/**
 * An Anthropic Messages API request passed through as-is (agent SDKs in sandboxes speak this),
 * with the model and limits already decided by the gateway.
 */
export interface RawRequest {
  modelId: string;
  /** The request body without `model` and `stream` (the gateway sets those). */
  body: Record<string, unknown>;
  /** Value of the anthropic-beta header, if any. */
  betas?: string;
  signal?: AbortSignal;
}

/** One event of an Anthropic streaming response (message_start, content_block_delta, ...). */
export type StreamEvent = Record<string, unknown> & { type: string };

export interface ModelProvider {
  readonly name: string;
  /** True when calls cost real money. */
  readonly live: boolean;
  send(req: ProviderRequest): Promise<ProviderResponse>;
  /** Exact prompt size in tokens (input side only), used to reserve the budget precisely. */
  countTokens(req: ProviderRequest): Promise<number>;
  /** Messages API passthrough, whole response (the Anthropic message object). */
  sendRaw(req: RawRequest): Promise<Record<string, unknown>>;
  /** Messages API passthrough, streamed events. */
  streamRaw(req: RawRequest): AsyncIterable<StreamEvent>;
  countTokensRaw(req: RawRequest): Promise<number>;
}

/** Usage from an Anthropic message or stream event, in the ledger's terms. */
export function usageOf(u: Record<string, unknown> | undefined, base?: TokenUsage): TokenUsage {
  const n = (v: unknown, d: number) => (typeof v === "number" ? v : d);
  return {
    inputTokens: n(u?.input_tokens, base?.inputTokens ?? 0),
    outputTokens: n(u?.output_tokens, base?.outputTokens ?? 0),
    cacheReadTokens: n(u?.cache_read_input_tokens, base?.cacheReadTokens ?? 0),
    cacheWriteTokens: n(u?.cache_creation_input_tokens, base?.cacheWriteTokens ?? 0),
  };
}

/** The ProviderRequest view of a raw body (for scripted fakes and token counting). */
export function asProviderRequest(req: RawRequest): ProviderRequest {
  const b = req.body;
  return {
    modelId: req.modelId,
    system: b.system as ProviderRequest["system"],
    messages: (b.messages ?? []) as GatewayMessage[],
    maxTokens: Number(b.max_tokens ?? 1024),
    tools: b.tools as ProviderRequest["tools"],
  };
}

type ScriptFn = (req: ProviderRequest) => ProviderResponse | Promise<ProviderResponse>;

/**
 * Free stand-in used whenever AIEM_MODEL_CALLS is not "on" (and in all tests). Answers with
 * a deterministic placeholder and plausible token counts, so the whole flow can run at no cost.
 */
export class FakeProvider implements ModelProvider {
  readonly name = "fake";
  readonly live: boolean = false;
  readonly calls: ProviderRequest[] = [];
  private readonly script: Array<ProviderResponse | ProviderError | ScriptFn> = [];
  /** When set, every unscripted call answers with this (tests). */
  fallbackReply?: ScriptFn;

  /** Queue scripted results (responses, errors, or functions of the request) for tests. */
  enqueue(...results: Array<ProviderResponse | ProviderError | ScriptFn>): this {
    this.script.push(...results);
    return this;
  }

  /** Clears scripted replies and the fallback (call between tests). */
  reset(): void {
    this.script.length = 0;
    this.fallbackReply = undefined;
  }

  /** The fake's own token count: about 4 characters per token. */
  async countTokens(req: ProviderRequest): Promise<number> {
    const chars =
      JSON.stringify(req.messages).length +
      JSON.stringify(req.system ?? "").length +
      JSON.stringify(req.tools ?? []).length;
    return Math.ceil(chars / 4);
  }

  async sendRaw(req: RawRequest): Promise<Record<string, unknown>> {
    const res = await this.send(asProviderRequest(req));
    return {
      id: `msg_fake_${this.calls.length}`,
      type: "message",
      role: "assistant",
      model: req.modelId,
      content: res.content,
      stop_reason: res.stopReason,
      stop_sequence: null,
      usage: {
        input_tokens: res.usage.inputTokens,
        output_tokens: res.usage.outputTokens,
        cache_read_input_tokens: res.usage.cacheReadTokens,
        cache_creation_input_tokens: res.usage.cacheWriteTokens,
      },
    };
  }

  /** Streams a scripted (or placeholder) reply as real Anthropic stream events. */
  async *streamRaw(req: RawRequest): AsyncIterable<StreamEvent> {
    const msg = await this.sendRaw(req);
    const usage = msg.usage as Record<string, number>;
    yield {
      type: "message_start",
      message: { ...msg, content: [], stop_reason: null, usage: { ...usage, output_tokens: 1 } },
    };
    for (const [index, block] of (msg.content as Array<Record<string, unknown>>).entries()) {
      if (block.type === "tool_use") {
        yield { type: "content_block_start", index, content_block: { ...block, input: {} } };
        yield {
          type: "content_block_delta",
          index,
          delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input ?? {}) },
        };
      } else {
        yield { type: "content_block_start", index, content_block: { type: "text", text: "" } };
        yield {
          type: "content_block_delta",
          index,
          delta: { type: "text_delta", text: String(block.text ?? "") },
        };
      }
      yield { type: "content_block_stop", index };
    }
    yield {
      type: "message_delta",
      delta: { stop_reason: msg.stop_reason, stop_sequence: null },
      usage: { output_tokens: usage.output_tokens },
    };
    yield { type: "message_stop" };
  }

  async countTokensRaw(req: RawRequest): Promise<number> {
    return this.countTokens(asProviderRequest(req));
  }

  async send(req: ProviderRequest): Promise<ProviderResponse> {
    this.calls.push(req);
    const next = this.script.shift();
    if (next instanceof ProviderError) throw next;
    if (typeof next === "function") return await next(req);
    if (next) return next;
    if (this.fallbackReply) return await this.fallbackReply(req);
    const text = req.jsonSchema
      ? JSON.stringify(exampleFor(req.jsonSchema))
      : `[fake ${req.modelId}] placeholder answer`;
    return {
      content: [{ type: "text", text }],
      stopReason: "end_turn",
      usage: {
        inputTokens: await this.countTokens(req),
        outputTokens: Math.min(req.maxTokens, Math.ceil(text.length / 4)),
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    };
  }
}

/**
 * Smallest value that satisfies a JSON Schema (object/array/string/number/boolean/enum), so
 * agents can be exercised end to end on the fake model. Arrays get one item.
 */
export function exampleFor(schema: Record<string, unknown>): unknown {
  // A schema can carry a realistic example for the fake model (stripped before real calls).
  if (schema["x-aiem-example"] !== undefined) return schema["x-aiem-example"];
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  switch (schema.type) {
    case "object": {
      const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
      const required = (schema.required ?? Object.keys(props)) as string[];
      return Object.fromEntries(required.map((k) => [k, exampleFor(props[k] ?? {})]));
    }
    case "array":
      return [exampleFor((schema.items ?? {}) as Record<string, unknown>)];
    case "integer":
    case "number":
      return typeof schema.minimum === "number" ? schema.minimum : 1;
    case "boolean":
      return true;
    case "string":
    default:
      return "example";
  }
}
