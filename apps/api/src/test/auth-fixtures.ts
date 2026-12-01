import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWTPayload } from "jose";
import { JwtVerifier } from "../identity/jwt.js";

export const TEST_DOMAIN = "test-tenant.example.auth0.com";
export const TEST_AUDIENCE = "https://api.aiem.test";

/** An in-memory "Auth0": signs tokens with a local RS256 key; the verifier trusts only it. */
export async function createTestAuth() {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test-key", alg: "RS256", use: "sig" };
  const verifier = new JwtVerifier(
    { domain: TEST_DOMAIN, audience: TEST_AUDIENCE },
    createLocalJWKSet({ keys: [jwk] }),
  );

  async function token(
    subject: string,
    claims: JWTPayload = {},
    opts: { issuer?: string; audience?: string; expiresIn?: string | number } = {},
  ): Promise<string> {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setSubject(subject)
      .setIssuer(opts.issuer ?? `https://${TEST_DOMAIN}/`)
      .setAudience(opts.audience ?? TEST_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(opts.expiresIn ?? "5m")
      .sign(privateKey);
  }

  return { verifier, token };
}
