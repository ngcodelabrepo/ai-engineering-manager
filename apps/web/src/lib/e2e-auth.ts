import "server-only";
import { SignJWT, importJWK, type JWK } from "jose";

/**
 * Test-only login used by the Playwright suite in CI, so end-to-end tests never need real
 * Auth0 credentials. It is active only when BOTH AIEM_E2E=1 and E2E_SIGNING_JWK are set; no
 * real environment sets either. The API trusts these tokens only when started with the
 * matching public key (AUTH_JWKS_JSON), which it refuses in production.
 */
export const E2E_COOKIE = "aiem_e2e_token";

export function e2eEnabled(): boolean {
  return process.env.AIEM_E2E === "1" && Boolean(process.env.E2E_SIGNING_JWK);
}

const NS = "https://aiem.ngcodelab.com/";

export async function mintE2eToken(user: {
  subject: string;
  email: string;
  name: string;
  mfa: boolean;
}): Promise<string> {
  const jwk = JSON.parse(process.env.E2E_SIGNING_JWK ?? "") as JWK;
  const key = await importJWK(jwk, "RS256");
  return new SignJWT({
    [`${NS}email`]: user.email,
    [`${NS}name`]: user.name,
    [`${NS}amr`]: user.mfa ? ["mfa"] : [],
  })
    .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
    .setSubject(user.subject)
    .setIssuer(`https://${process.env.AUTH0_DOMAIN}/`)
    .setAudience(process.env.AUTH0_AUDIENCE ?? "")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(key);
}
