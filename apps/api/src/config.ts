/** API configuration from the environment (see .env.example). Throws early on missing values. */
export interface ApiConfig {
  port: number;
  databaseUrl: string;
  auth0: {
    /** Tenant domain, e.g. dev-xxxx.us.auth0.com */
    domain: string;
    /** API Identifier configured in Auth0; tokens must carry it as `aud`. */
    audience: string;
    /**
     * End-to-end tests only: a JSON Web Key Set to trust instead of the tenant's JWKS, so CI can
     * sign tokens without Auth0. Refused when NODE_ENV=production.
     */
    localJwks?: { keys: unknown[] };
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`Missing required environment variable ${name}`);
    return value;
  };
  let localJwks: { keys: unknown[] } | undefined;
  if (env.AUTH_JWKS_JSON) {
    if (env.NODE_ENV === "production") {
      throw new Error("AUTH_JWKS_JSON is for end-to-end tests and is refused in production");
    }
    localJwks = JSON.parse(env.AUTH_JWKS_JSON) as { keys: unknown[] };
  }
  return {
    port: Number(env.PORT ?? 3001),
    databaseUrl: required("DATABASE_URL"),
    auth0: {
      domain: required("AUTH0_DOMAIN"),
      audience: required("AUTH0_AUDIENCE"),
      localJwks,
    },
  };
}
