import "reflect-metadata";
import { PGlite } from "@electric-sql/pglite";
import { Controller, Module, Param, Post, type INestApplication } from "@nestjs/common";
import { configureApp } from "../app-setup.js";
import { NestFactory } from "@nestjs/core";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { AddressInfo } from "node:net";
import { AppModule } from "../app.module.js";
import { migrationsFolder, type Db } from "../db/client.js";
import * as schema from "../db/schema.js";
import { RequirePermission } from "../identity/decorators.js";
import type { CoreDeps } from "../core.module.js";
import type { Storage } from "../storage/storage.js";
import { createTestAuth } from "./auth-fixtures.js";

/** Test-only route guarded by an MFA-requiring permission. */
@Controller("test")
class ProbeController {
  @Post("orgs/:orgId/approve")
  @RequirePermission("decision:approve")
  approve(@Param("orgId") orgId: string) {
    return { approved: orgId };
  }
}

/**
 * Boots the real API on a random port against PGlite (Postgres compiled to WASM, in-process)
 * with all migrations applied, and a local token issuer standing in for Auth0.
 */
export async function startTestApp(
  overrides: Pick<
    CoreDeps,
    | "modelProvider"
    | "budgetLimits"
    | "runTokens"
    | "temporalClient"
    | "githubApp"
    | "githubTokens"
    | "githubWebhookSecret"
    | "sandbox"
    | "execution"
    | "evalExecutor"
    | "mailer"
  > = {},
  options: { listenHost?: string } = {},
) {
  const pglite = new PGlite();
  const db = drizzle(pglite, { schema });
  await migrate(db, { migrationsFolder });
  const auth = await createTestAuth();
  const presigned: Array<{ key: string; contentType: string; sizeBytes: number }> = [];
  /** In-memory object store: tests "upload" by setting objects.set(key, sizeBytes). */
  const objects = new Map<string, number>();
  /** Bodies stored by the platform itself (MD-2 build artifacts). */
  const bodies = new Map<string, Buffer>();
  const storage: Storage = {
    presignPut: async (key, contentType, sizeBytes) => {
      presigned.push({ key, contentType, sizeBytes });
      return `https://storage.test/${key}?signature=fake`;
    },
    head: async (key) => (objects.has(key) ? { sizeBytes: objects.get(key)! } : null),
    delete: async (key) => {
      objects.delete(key);
      bodies.delete(key);
    },
    put: async (key, body) => {
      objects.set(key, body.length);
      bodies.set(key, body);
    },
    presignGet: async (key, filename) =>
      `https://storage.test/${key}?download=${encodeURIComponent(filename)}&signature=fake`,
  };

  @Module({
    imports: [
      AppModule.forRoot({
        db: db as unknown as Db,
        verifier: auth.verifier,
        storage,
        sleep: async () => undefined,
        ...overrides,
      }),
    ],
    controllers: [ProbeController],
  })
  class TestModule {}

  const app: INestApplication = await NestFactory.create(TestModule, {
    logger: false,
    rawBody: true,
  });
  configureApp(app);
  // Sandbox tests reach the API from containers, so they listen on every interface.
  await app.listen(0, options.listenHost ?? "127.0.0.1");
  const { port } = app.getHttpServer().address() as AddressInfo;
  const base = `http://127.0.0.1:${port}/api/v1`;

  /** Like call(), with arbitrary headers and no bearer token. */
  async function callWithHeaders(
    method: string,
    path: string,
    opts: { headers?: Record<string, string>; body?: unknown } = {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: assertions read arbitrary JSON
  ): Promise<{ status: number; body: any }> {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(opts.headers ?? {}),
        ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  }

  async function call(
    method: string,
    path: string,
    opts: { token?: string; body?: unknown } = {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: assertions read arbitrary JSON
  ): Promise<{ status: number; body: any }> {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  }

  return {
    call,
    /** A provider from the running Nest app (services, runners). */
    get: <T>(token: unknown): T => app.get(token as never) as T,
    callWithHeaders,
    /** Base URL of the API, e.g. http://127.0.0.1:1234/api/v1. */
    base,
    token: auth.token,
    presigned,
    objects,
    bodies,
    /** Direct database access for tests that must bypass the API (e.g. tampering). */
    pglite,
    db: db as unknown as Db,
    close: async () => {
      await app.close();
      await pglite.close();
    },
  };
}
