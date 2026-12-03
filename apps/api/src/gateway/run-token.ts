import { SignJWT, jwtVerify } from "jose";

/**
 * Run-scoped tokens: what a worker or sandbox presents to the gateway instead of an API key.
 * Each token names one organisation, one agent run and (optionally) one ticket, and expires,
 * so a leaked token can spend at most that run's remaining budget before it expires.
 */
export interface RunContext {
  orgId: string;
  runId: string;
  ticketId?: string;
  /**
   * Registry models this run may use, in fallback order, decided by the allocation service.
   * Required for the Anthropic-compatible endpoint: the agent never picks its own model.
   */
  models?: string[];
  effort?: "low" | "medium" | "high" | "max";
}

const ISSUER = "aiem-gateway";

/** Nest injection token for the RunTokens signer. */
export const RUN_TOKENS = Symbol("RUN_TOKENS");

export class RunTokens {
  private readonly key: Uint8Array;

  constructor(secret: string) {
    if (secret.length < 32) throw new Error("GATEWAY_TOKEN_SECRET must be at least 32 characters");
    this.key = new TextEncoder().encode(secret);
  }

  mint(ctx: RunContext, ttlSeconds = 2 * 60 * 60): Promise<string> {
    return new SignJWT({
      org: ctx.orgId,
      ...(ctx.ticketId ? { tkt: ctx.ticketId } : {}),
      ...(ctx.models?.length ? { mdl: ctx.models } : {}),
      ...(ctx.effort ? { eff: ctx.effort } : {}),
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(ISSUER)
      .setSubject(ctx.runId)
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + ttlSeconds)
      .sign(this.key);
  }

  async verify(token: string): Promise<RunContext> {
    const { payload } = await jwtVerify(token, this.key, { issuer: ISSUER, algorithms: ["HS256"] });
    if (typeof payload.sub !== "string" || typeof payload.org !== "string") {
      throw new Error("malformed run token");
    }
    const models =
      Array.isArray(payload.mdl) && payload.mdl.every((m) => typeof m === "string")
        ? (payload.mdl as string[])
        : undefined;
    const effort = ["low", "medium", "high", "max"].includes(payload.eff as string)
      ? (payload.eff as RunContext["effort"])
      : undefined;
    return {
      orgId: payload.org,
      runId: payload.sub,
      ticketId: typeof payload.tkt === "string" ? payload.tkt : undefined,
      ...(models ? { models } : {}),
      ...(effort ? { effort } : {}),
    };
  }
}
