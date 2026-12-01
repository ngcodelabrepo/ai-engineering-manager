import { SignJWT, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { createTestAuth, TEST_DOMAIN } from "../test/auth-fixtures.js";
import { TokenError } from "./jwt.js";

describe("JwtVerifier", () => {
  let auth: Awaited<ReturnType<typeof createTestAuth>>;
  beforeAll(async () => {
    auth = await createTestAuth();
  });

  it("accepts a valid token and reads subject, email and amr", async () => {
    const t = await auth.token("auth0|alice", { email: "alice@example.com", amr: ["mfa"] });
    await expect(auth.verifier.verify(t)).resolves.toEqual({
      subject: "auth0|alice",
      email: "alice@example.com",
      name: undefined,
      amr: ["mfa"],
    });
  });

  it("reads namespaced claims added by the Auth0 post-login Action", async () => {
    const ns = "https://aiem.ngcodelab.com/";
    const t = await auth.token("auth0|dana", {
      [`${ns}email`]: "dana@example.com",
      [`${ns}name`]: "Dana",
      [`${ns}amr`]: ["mfa"],
    });
    await expect(auth.verifier.verify(t)).resolves.toEqual({
      subject: "auth0|dana",
      email: "dana@example.com",
      name: "Dana",
      amr: ["mfa"],
    });
  });

  it("defaults amr to an empty list", async () => {
    const p = await auth.verifier.verify(await auth.token("auth0|bob"));
    expect(p.amr).toEqual([]);
  });

  it.each([
    ["wrong audience", { audience: "https://other.api" }],
    ["wrong issuer", { issuer: "https://evil.example.com/" }],
    ["expired", { expiresIn: Math.floor(Date.now() / 1000) - 60 }],
  ])("rejects a token with %s", async (_label, opts) => {
    const t = await auth.token("auth0|carol", {}, opts);
    await expect(auth.verifier.verify(t)).rejects.toBeInstanceOf(TokenError);
  });

  it("rejects a token signed by a different key", async () => {
    const { privateKey } = await generateKeyPair("RS256");
    const forged = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setSubject("auth0|mallory")
      .setIssuer(`https://${TEST_DOMAIN}/`)
      .setAudience("https://api.aiem.test")
      .setExpirationTime("5m")
      .sign(privateKey);
    await expect(auth.verifier.verify(forged)).rejects.toBeInstanceOf(TokenError);
  });

  it("rejects garbage", async () => {
    await expect(auth.verifier.verify("not-a-jwt")).rejects.toBeInstanceOf(TokenError);
  });
});
