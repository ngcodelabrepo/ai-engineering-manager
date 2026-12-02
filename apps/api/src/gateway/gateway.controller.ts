import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  UnauthorizedException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { Public, RequirePermission } from "../identity/decorators.js";
import { GatewayService, type GatewayRequest } from "./gateway.service.js";
import { RUN_TOKENS, RunTokens } from "./run-token.js";

function parseRequest(body: Record<string, unknown> | undefined): GatewayRequest {
  if (!body || typeof body.model !== "string")
    throw new UnprocessableEntityException("model is required");
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw new UnprocessableEntityException("messages must be a non-empty list");
  }
  if (!Number.isInteger(body.maxTokens))
    throw new UnprocessableEntityException("maxTokens must be an integer");
  if (
    body.fallbacks !== undefined &&
    !(Array.isArray(body.fallbacks) && body.fallbacks.every((f) => typeof f === "string"))
  ) {
    throw new UnprocessableEntityException("fallbacks must be a list of model references");
  }
  if (
    body.effort !== undefined &&
    !["low", "medium", "high", "max"].includes(body.effort as string)
  ) {
    throw new UnprocessableEntityException("effort must be low, medium, high or max");
  }
  return body as unknown as GatewayRequest;
}

@Controller()
export class GatewayController {
  constructor(
    @Inject(GatewayService) private readonly gateway: GatewayService,
    @Inject(RUN_TOKENS) private readonly tokens: RunTokens,
  ) {}

  /**
   * Model calls from workers and sandboxes. Authenticated by a run-scoped token
   * (x-aiem-run-token), not a user login, and never by a provider API key.
   */
  @Public()
  @Post("gateway/messages")
  @HttpCode(200)
  async messages(
    @Headers("x-aiem-run-token") token: string | undefined,
    @Body() body: Record<string, unknown>,
  ) {
    if (!token) throw new UnauthorizedException({ code: "run_token_required" });
    let ctx;
    try {
      ctx = await this.tokens.verify(token);
    } catch {
      throw new UnauthorizedException({ code: "invalid_run_token" });
    }
    return this.gateway.call(ctx, parseRequest(body));
  }

  /** Spending for one month: totals, by day, by model and by ticket, against the limits. */
  @Get("orgs/:orgId/costs")
  @RequirePermission("audit:read")
  costs(@Param("orgId") orgId: string, @Query("month") month?: string) {
    if (month !== undefined && !/^\d{4}-\d{2}$/.test(month)) {
      throw new UnprocessableEntityException("month must be YYYY-MM");
    }
    return this.gateway.costs(orgId, month);
  }
}
