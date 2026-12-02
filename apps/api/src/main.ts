import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { loadConfig } from "./config.js";
import { createDb, createPool } from "./db/client.js";
import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import { JwtVerifier } from "./identity/jwt.js";
import { AnthropicProvider } from "./gateway/anthropic.provider.js";
import { limitsFromEnv } from "./gateway/budget.js";
import { FakeProvider, type ModelProvider } from "./gateway/provider.js";
import { RunTokens } from "./gateway/run-token.js";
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

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  const app = await NestFactory.create(
    AppModule.forRoot({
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
    }),
  );
  app.setGlobalPrefix("api/v1");
  app.enableShutdownHooks();
  await app.listen(config.port);
  process.once("SIGTERM", () => void pool.end());
}

void bootstrap();
