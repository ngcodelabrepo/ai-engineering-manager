import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { configureApp } from "./app-setup.js";
import { AppModule } from "./app.module.js";
import { loadConfig } from "./config.js";
import { buildDeps } from "./deps.js";

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const { deps, pool } = await buildDeps(config);
  const app = await NestFactory.create(AppModule.forRoot(deps), { rawBody: true });
  configureApp(app);
  app.enableShutdownHooks();
  await app.listen(config.port);
  process.once("SIGTERM", () => void pool.end());
}

void bootstrap();
