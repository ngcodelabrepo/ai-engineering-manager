/** API configuration from the environment (see .env.example). Throws early on missing values. */
export interface ApiConfig {
  port: number;
  databaseUrl: string;
  auth0: {
    /** Tenant domain, e.g. dev-xxxx.us.auth0.com */
    domain: string;
    /** API Identifier configured in Auth0; tokens must carry it as `aud`. */
    audience: string;
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`Missing required environment variable ${name}`);
    return value;
  };
  return {
    port: Number(env.PORT ?? 3001),
    databaseUrl: required("DATABASE_URL"),
    auth0: {
      domain: required("AUTH0_DOMAIN"),
      audience: required("AUTH0_AUDIENCE"),
    },
  };
}
