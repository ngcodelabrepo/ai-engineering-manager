import { Client, Connection } from "@temporalio/client";
import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import { readFileSync } from "node:fs";
import type pg from "pg";
import type { ApiConfig } from "./config.js";
import type { CoreDeps } from "./core.module.js";
import { createDb, createPool } from "./db/client.js";
import { AnthropicProvider } from "./gateway/anthropic.provider.js";
import { limitsFromEnv } from "./gateway/budget.js";
import { FakeProvider, type ModelProvider } from "./gateway/provider.js";
import { RunTokens } from "./gateway/run-token.js";
import { executionConfigFromEnv } from "./execution/config.js";
import { GitHubAppClient } from "./github/app-client.js";
import { GitHubTokens } from "./github/github-tokens.js";
import { JwtVerifier } from "./identity/jwt.js";
import { mailerFromEnv } from "./notifications/mailer.js";
import { S3Storage, s3ConfigFromEnv } from "./storage/storage.js";

/**
 * Real model calls are OFF unless AIEM_MODEL_CALLS=on. Off means every agent talks to a free
 * fake model, so nothing is ever spent by accident.
 */
function modelProviderFromEnv(): ModelProvider {
  if (process.env.AIEM_MODEL_CALLS !== "on") {
    console.log("model calls: OFF (fake model, no cost). Set AIEM_MODEL_CALLS=on to call Claude.");
    return new FakeProvider();
  }
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("AIEM_MODEL_CALLS=on needs ANTHROPIC_API_KEY");
  console.log("model calls: ON (Anthropic API, real cost)");
  return new AnthropicProvider(key);
}

/** Durable workflows need Temporal; AIEM_INPROCESS_WORKFLOWS=1 is for quick local trials only. */
async function temporalClientFromEnv(): Promise<Client | undefined> {
  if (process.env.AIEM_INPROCESS_WORKFLOWS === "1") {
    console.log("workflows: IN-PROCESS (not durable; for local trials only)");
    return undefined;
  }
  const address = process.env.TEMPORAL_ADDRESS ?? "127.0.0.1:7233";
  const connection = await Connection.connect({ address });
  console.log(`workflows: Temporal at ${address}`);
  return new Client({ connection, namespace: process.env.TEMPORAL_NAMESPACE ?? "default" });
}

/**
 * GitHub App from GITHUB_APP_ID, GITHUB_APP_SLUG and the private key (a file path in
 * GITHUB_APP_PRIVATE_KEY_PATH, or the PEM itself in GITHUB_APP_PRIVATE_KEY, e.g. from GitHub
 * Secrets). This is the only place the key is read. Without them GitHub features are off.
 */
function githubAppFromEnv(): GitHubAppClient | undefined {
  const appId = process.env.GITHUB_APP_ID;
  const slug = process.env.GITHUB_APP_SLUG;
  const path = process.env.GITHUB_APP_PRIVATE_KEY_PATH;
  const pem = process.env.GITHUB_APP_PRIVATE_KEY ?? (path ? readFileSync(path, "utf8") : undefined);
  if (!appId || !slug || !pem) {
    console.log("github: OFF (set GITHUB_APP_ID, GITHUB_APP_SLUG and the private key to connect)");
    return undefined;
  }
  console.log(`github: App ${slug} (id ${appId})`);
  return new GitHubAppClient({ appId, slug, privateKeyPem: pem });
}

/** Git-proxy tokens must verify in every API and worker process: a shared secret is required. */
function githubTokensFromEnv(): GitHubTokens | undefined {
  const secret = process.env.GIT_PROXY_TOKEN_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === "production")
      throw new Error("GIT_PROXY_TOKEN_SECRET is required");
    return undefined; // development: a random per-process secret
  }
  return new GitHubTokens(secret);
}

/** Builds the process-wide dependencies shared by the API (main.ts) and its worker (worker.ts). */
export async function buildDeps(config: ApiConfig): Promise<{ deps: CoreDeps; pool: pg.Pool }> {
  const pool = createPool(config.databaseUrl);
  return {
    pool,
    deps: {
      db: createDb(pool),
      verifier: config.auth0.localJwks
        ? new JwtVerifier(config.auth0, createLocalJWKSet(config.auth0.localJwks as JSONWebKeySet))
        : new JwtVerifier(config.auth0),
      storage: new S3Storage(s3ConfigFromEnv()),
      modelProvider: modelProviderFromEnv(),
      budgetLimits: limitsFromEnv(),
      runTokens: process.env.GATEWAY_TOKEN_SECRET
        ? new RunTokens(process.env.GATEWAY_TOKEN_SECRET)
        : undefined,
      temporalClient: await temporalClientFromEnv(),
      githubApp: githubAppFromEnv(),
      githubTokens: githubTokensFromEnv(),
      githubWebhookSecret: process.env.GITHUB_WEBHOOK_SECRET || undefined,
      execution: executionConfigFromEnv(config.port),
      mailer: mailerFromEnv(),
      webBaseUrl: process.env.APP_BASE_URL ?? "http://localhost:3000",
    },
  };
}
