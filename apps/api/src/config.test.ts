import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

const base = {
  DATABASE_URL: "postgres://x",
  AUTH0_DOMAIN: "tenant.auth0.com",
  AUTH0_AUDIENCE: "https://api.test",
};

describe("loadConfig", () => {
  it("requires the database and Auth0 settings", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ DATABASE_URL: "x" })).toThrow(/AUTH0_DOMAIN/);
  });

  it("trusts the tenant JWKS by default", () => {
    expect(loadConfig(base).auth0.localJwks).toBeUndefined();
  });

  it("accepts a local JWKS for end-to-end tests", () => {
    const cfg = loadConfig({ ...base, AUTH_JWKS_JSON: '{"keys":[{"kty":"RSA"}]}' });
    expect(cfg.auth0.localJwks?.keys).toHaveLength(1);
  });

  it("refuses a local JWKS in production", () => {
    expect(() =>
      loadConfig({ ...base, NODE_ENV: "production", AUTH_JWKS_JSON: '{"keys":[]}' }),
    ).toThrow(/refused in production/);
  });
});
