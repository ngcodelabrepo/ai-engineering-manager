import {
  Controller,
  Headers,
  HttpCode,
  Inject,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type { HttpRequest as Request } from "./http-types.js";
import { createHmac, timingSafeEqual } from "node:crypto";
import { GITHUB_WEBHOOK_SECRET } from "../core.module.js";
import { Public } from "../identity/decorators.js";
import { GitHubService } from "./github.service.js";

/** Verifies X-Hub-Signature-256 (HMAC-SHA256 of the raw body) in constant time. */
export function validSignature(secret: string, body: Buffer, header: string | undefined): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
  const given = Buffer.from(header);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

@Controller("github")
export class WebhooksController {
  constructor(
    @Inject(GitHubService) private readonly github: GitHubService,
    @Inject(GITHUB_WEBHOOK_SECRET) private readonly secret: string | null,
  ) {}

  @Public()
  @Post("webhooks")
  @HttpCode(202)
  async receive(
    @Req() req: Request,
    @Headers("x-hub-signature-256") signature: string | undefined,
    @Headers("x-github-event") event: string | undefined,
    @Headers("x-github-delivery") deliveryId: string | undefined,
  ) {
    if (!this.secret) throw new ServiceUnavailableException("GitHub webhooks are not configured");
    if (!req.rawBody || !validSignature(this.secret, req.rawBody, signature)) {
      throw new UnauthorizedException("invalid signature");
    }
    if (!event || !deliveryId) throw new UnauthorizedException("missing GitHub headers");
    const payload = JSON.parse(req.rawBody.toString("utf8")) as Record<string, unknown>;
    return this.github.handleWebhook(deliveryId, event, payload);
  }
}
