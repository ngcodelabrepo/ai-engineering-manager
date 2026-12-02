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

export interface ModelProvider {
  readonly name: string;
  /** True when calls cost real money. */
  readonly live: boolean;
  send(req: ProviderRequest): Promise<ProviderResponse>;
  /** Exact prompt size in tokens (input side only), used to reserve the budget precisely. */
  countTokens(req: ProviderRequest): Promise<number>;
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
