import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { loadConfig } from "./config.js";
import { createDb, createPool } from "./db/client.js";
import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import { JwtVerifier } from "./identity/jwt.js";
import { S3Storage, s3ConfigFromEnv } from "./storage/storage.js";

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
    }),
  );
  app.setGlobalPrefix("api/v1");
  app.enableShutdownHooks();
  await app.listen(config.port);
  process.once("SIGTERM", () => void pool.end());
}

void bootstrap();
