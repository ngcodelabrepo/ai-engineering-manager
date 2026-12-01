import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

/** The authenticated caller, taken from a verified Auth0 access token. */
export interface Principal {
  subject: string;
  /** Authentication methods; contains "mfa" when the user completed multi-factor login. */
  amr: string[];
  email?: string;
  name?: string;
}

export class TokenError extends Error {}

/**
 * Auth0 access tokens carry no email, name or MFA info by default. A post-login Action
 * (docs/auth0.md) adds them under this namespace; plain claims are accepted too.
 */
export const CLAIM_NAMESPACE = "https://aiem.ngcodelab.com/";

function claim(payload: Record<string, unknown>, name: string): unknown {
  return payload[CLAIM_NAMESPACE + name] ?? payload[name];
}

/**
 * Verifies Auth0 access tokens: RS256 signature against the tenant's JWKS, issuer, audience
 * and expiry. Keys are fetched once and cached by jose; rotation is handled automatically.
 */
export class JwtVerifier {
  private readonly issuer: string;

  constructor(
    private readonly options: { domain: string; audience: string },
    private readonly keys: JWTVerifyGetKey = createRemoteJWKSet(
      new URL(`https://${options.domain}/.well-known/jwks.json`),
    ),
  ) {
    this.issuer = `https://${options.domain}/`;
  }

  async verify(token: string): Promise<Principal> {
    try {
      const { payload } = await jwtVerify(token, this.keys, {
        issuer: this.issuer,
        audience: this.options.audience,
        algorithms: ["RS256"],
        clockTolerance: 5,
      });
      if (typeof payload.sub !== "string" || payload.sub.length === 0) {
        throw new TokenError("token has no subject");
      }
      const rawAmr = claim(payload, "amr");
      const amr = Array.isArray(rawAmr)
        ? rawAmr.filter((v): v is string => typeof v === "string")
        : [];
      const email = claim(payload, "email");
      const name = claim(payload, "name");
      return {
        subject: payload.sub,
        amr,
        email: typeof email === "string" ? email : undefined,
        name: typeof name === "string" ? name : undefined,
      };
    } catch (err) {
      if (err instanceof TokenError) throw err;
      throw new TokenError(err instanceof Error ? err.message : "invalid token");
    }
  }
}
