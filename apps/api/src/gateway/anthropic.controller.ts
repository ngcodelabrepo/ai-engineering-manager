import { All, Body, Controller, HttpException, Inject, Post, Req, Res } from "@nestjs/common";
import type { HttpRequest, HttpResponse } from "../github/http-types.js";
import { Public } from "../identity/decorators.js";
import { GatewayService } from "./gateway.service.js";
import { RUN_TOKENS, RunTokens, type RunContext } from "./run-token.js";

/** Anthropic error types by HTTP status, so SDK clients retry (or stop) correctly. */
const ERROR_TYPE: Record<number, string> = {
  400: "invalid_request_error",
  401: "authentication_error",
  402: "permission_error",
  403: "permission_error",
  404: "not_found_error",
  413: "request_too_large",
  429: "rate_limit_error",
  503: "overloaded_error",
  529: "overloaded_error",
};

/**
 * Anthropic-compatible Messages API for agent SDKs running in sandboxes (MA-10). The SDK sets
 * ANTHROPIC_BASE_URL to .../gateway/anthropic and authenticates with its run token (x-api-key
 * or bearer, from an apiKeyHelper file, never an environment variable). The token's allocation
 * decides the model; every call is budgeted and recorded like any other gateway call.
 */
@Controller("gateway/anthropic/v1")
export class AnthropicGatewayController {
  constructor(
    @Inject(GatewayService) private readonly gateway: GatewayService,
    @Inject(RUN_TOKENS) private readonly tokens: RunTokens,
  ) {}

  private async context(req: HttpRequest): Promise<RunContext | null> {
    const bearer = req.get("authorization")?.replace(/^Bearer\s+/i, "");
    const token = req.get("x-api-key") ?? bearer;
    if (!token) return null;
    try {
      return await this.tokens.verify(token);
    } catch {
      return null;
    }
  }

  private fail(res: HttpResponse, err: unknown) {
    const status = err instanceof HttpException ? err.getStatus() : 500;
    const r = err instanceof HttpException ? (err.getResponse() as Record<string, unknown>) : {};
    const message =
      typeof r.message === "string"
        ? `${typeof r.code === "string" ? `${r.code}: ` : ""}${r.message}`
        : "internal error";
    // Budget refusals are final for the agent: a permission error, which SDKs do not retry.
    const httpStatus = r.code === "budget_exceeded" ? 403 : status;
    res
      .status(httpStatus)
      .type("application/json")
      .send(
        JSON.stringify({
          type: "error",
          error: { type: ERROR_TYPE[httpStatus] ?? "api_error", message },
        }),
      );
  }

  @Public()
  @Post("messages")
  async messages(
    @Req() req: HttpRequest,
    @Res() res: HttpResponse,
    @Body() body: Record<string, unknown>,
  ) {
    const ctx = await this.context(req);
    if (!ctx) return this.fail(res, new HttpException({ message: "invalid run token" }, 401));
    const betas = req.get("anthropic-beta");
    const abort = new AbortController();
    res.on("close", () => abort.abort());

    if (body?.stream !== true) {
      try {
        const msg = await this.gateway.anthropic(ctx, body ?? {}, { betas, signal: abort.signal });
        return res.status(200).type("application/json").send(JSON.stringify(msg));
      } catch (err) {
        return this.fail(res, err);
      }
    }

    let started = false;
    const write = (ev: Record<string, unknown> & { type: string }) => {
      if (!started) {
        started = true;
        res.status(200);
        res.setHeader("content-type", "text/event-stream");
        res.setHeader("cache-control", "no-cache");
        res.setHeader("connection", "keep-alive");
      }
      res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
    };
    try {
      await this.gateway.anthropic(ctx, body, { betas, signal: abort.signal, onEvent: write });
      res.end();
    } catch (err) {
      if (!started) return this.fail(res, err);
      const message = err instanceof Error ? err.message : "stream failed";
      res.write(
        `event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "api_error", message } })}\n\n`,
      );
      res.end();
    }
  }

  @Public()
  @Post("messages/count_tokens")
  async countTokens(
    @Req() req: HttpRequest,
    @Res() res: HttpResponse,
    @Body() body: Record<string, unknown>,
  ) {
    const ctx = await this.context(req);
    if (!ctx) return this.fail(res, new HttpException({ message: "invalid run token" }, 401));
    try {
      const out = await this.gateway.anthropicCountTokens(
        ctx,
        body ?? {},
        req.get("anthropic-beta"),
      );
      res.status(200).type("application/json").send(JSON.stringify(out));
    } catch (err) {
      this.fail(res, err);
    }
  }

  /** Anything else of the Anthropic API is not offered to sandboxes. */
  @Public()
  @All("*path")
  other(@Res() res: HttpResponse) {
    this.fail(
      res,
      new HttpException({ message: "not available through the platform gateway" }, 404),
    );
  }
}
