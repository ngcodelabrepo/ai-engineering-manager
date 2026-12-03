import Anthropic, {
  APIConnectionError,
  APIError,
  InternalServerError,
  RateLimitError,
} from "@anthropic-ai/sdk";
import {
  ProviderError,
  type ModelProvider,
  type ProviderRequest,
  type ProviderResponse,
  type RawRequest,
  type StreamEvent,
} from "./provider.js";

/**
 * Anthropic Messages API. The API key is passed in once by main.ts and lives only inside this
 * client; nothing else in the platform reads ANTHROPIC_API_KEY. The SDK's own retries are off:
 * the gateway retries and falls back so every attempt is budgeted and recorded.
 */
export class AnthropicProvider implements ModelProvider {
  readonly name = "anthropic";
  readonly live = true;
  private readonly client: Anthropic;

  private readonly raw: AnthropicRawMethods;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey, maxRetries: 0, timeout: 10 * 60 * 1000 });
    this.raw = anthropicRaw(this.client);
  }

  sendRaw(req: RawRequest) {
    return this.raw.sendRaw(req);
  }
  streamRaw(req: RawRequest) {
    return this.raw.streamRaw(req);
  }
  countTokensRaw(req: RawRequest) {
    return this.raw.countTokensRaw(req);
  }

  /** Anthropic's token-counting endpoint is free; it gives the exact prompt size. */
  async countTokens(req: ProviderRequest): Promise<number> {
    try {
      const res = await this.client.messages.countTokens({
        model: req.modelId,
        messages: req.messages,
        ...(req.system !== undefined ? { system: req.system } : {}),
        ...(req.tools ? { tools: req.tools } : {}),
      } as unknown as Anthropic.MessageCountTokensParams);
      return res.input_tokens;
    } catch (err) {
      if (
        err instanceof RateLimitError ||
        err instanceof InternalServerError ||
        err instanceof APIConnectionError
      ) {
        throw new ProviderError(err.message, true, (err as APIError).status);
      }
      if (err instanceof APIError) throw new ProviderError(err.message, false, err.status);
      throw err;
    }
  }

  async send(req: ProviderRequest): Promise<ProviderResponse> {
    const outputConfig: Record<string, unknown> = {};
    if (req.effort) outputConfig.effort = req.effort;
    if (req.jsonSchema) {
      outputConfig.format = { type: "json_schema", schema: stripPlatformKeys(req.jsonSchema) };
    }
    const params = {
      model: req.modelId,
      max_tokens: req.maxTokens,
      messages: req.messages,
      ...(req.system !== undefined ? { system: req.system } : {}),
      ...(req.tools ? { tools: req.tools } : {}),
      ...(Object.keys(outputConfig).length ? { output_config: outputConfig } : {}),
    } as unknown as Anthropic.MessageCreateParamsNonStreaming;

    try {
      const msg = await this.client.messages.create(params);
      return {
        content: msg.content as unknown as Array<Record<string, unknown>>,
        stopReason: msg.stop_reason,
        usage: {
          inputTokens: msg.usage.input_tokens,
          outputTokens: msg.usage.output_tokens,
          cacheReadTokens: msg.usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: msg.usage.cache_creation_input_tokens ?? 0,
        },
      };
    } catch (err) {
      if (err instanceof RateLimitError || err instanceof InternalServerError) {
        throw new ProviderError(err.message, true, err.status);
      }
      if (err instanceof APIConnectionError) throw new ProviderError(err.message, true);
      if (err instanceof APIError) throw new ProviderError(err.message, false, err.status);
      throw err;
    }
  }
}

/** Maps SDK errors to ProviderError (retryable: rate limits, overload, 5xx, network). */
function providerError(err: unknown): unknown {
  if (
    err instanceof RateLimitError ||
    err instanceof InternalServerError ||
    err instanceof APIConnectionError
  ) {
    return new ProviderError(err.message, true, (err as APIError).status);
  }
  if (err instanceof APIError) {
    return new ProviderError(
      err.message,
      err.status === 529 || (err.status ?? 0) >= 500,
      err.status,
    );
  }
  return err;
}

function rawParams(req: RawRequest) {
  return { ...req.body, model: req.modelId };
}

function rawOptions(req: RawRequest) {
  return {
    ...(req.signal ? { signal: req.signal } : {}),
    ...(req.betas ? { headers: { "anthropic-beta": req.betas } } : {}),
  };
}

export interface AnthropicRawMethods {
  sendRaw(req: RawRequest): Promise<Record<string, unknown>>;
  streamRaw(req: RawRequest): AsyncIterable<StreamEvent>;
  countTokensRaw(req: RawRequest): Promise<number>;
}

/** Raw passthrough on the same client (no SDK retries: the gateway retries and budgets). */
export function anthropicRaw(client: Anthropic): AnthropicRawMethods {
  return {
    async sendRaw(req) {
      try {
        const msg = await client.messages.create(
          {
            ...rawParams(req),
            stream: false,
          } as unknown as Anthropic.MessageCreateParamsNonStreaming,
          rawOptions(req),
        );
        return msg as unknown as Record<string, unknown>;
      } catch (err) {
        throw providerError(err);
      }
    },
    async *streamRaw(req) {
      let stream;
      try {
        stream = await client.messages.create(
          { ...rawParams(req), stream: true } as unknown as Anthropic.MessageCreateParamsStreaming,
          rawOptions(req),
        );
      } catch (err) {
        throw providerError(err);
      }
      try {
        for await (const ev of stream) yield ev as unknown as StreamEvent;
      } catch (err) {
        throw providerError(err);
      }
    },
    async countTokensRaw(req) {
      const b = req.body;
      try {
        const res = await client.messages.countTokens(
          {
            model: req.modelId,
            messages: b.messages,
            ...(b.system !== undefined ? { system: b.system } : {}),
            ...(b.tools ? { tools: b.tools } : {}),
            ...(b.tool_choice ? { tool_choice: b.tool_choice } : {}),
            ...(b.thinking ? { thinking: b.thinking } : {}),
          } as unknown as Anthropic.MessageCountTokensParams,
          rawOptions(req),
        );
        return res.input_tokens;
      } catch (err) {
        throw providerError(err);
      }
    },
  };
}

/**
 * Removes platform-only schema keys ("x-aiem-*", e.g. the fake model's example) so the
 * Anthropic API only sees standard JSON Schema.
 */
export function stripPlatformKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripPlatformKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([k]) => !k.startsWith("x-aiem-"))
        .map(([k, v]) => [k, stripPlatformKeys(v)]),
    );
  }
  return value;
}
