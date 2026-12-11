import { Global, Module, type DynamicModule } from "@nestjs/common";
import { DB, type Db } from "./db/client.js";
import type { JwtVerifier } from "./identity/jwt.js";
import { JWT_VERIFIER } from "./identity/tokens.js";
import { randomBytes } from "node:crypto";
import { DEFAULT_LIMITS, type BudgetLimits } from "./gateway/budget.js";
import { BUDGET_LIMITS, GATEWAY_SLEEP, MODEL_PROVIDER } from "./gateway/gateway.service.js";
import { FakeProvider, type ModelProvider } from "./gateway/provider.js";
import { RUN_TOKENS, RunTokens } from "./gateway/run-token.js";
import type { Client } from "@temporalio/client";
import { STORAGE, type Storage } from "./storage/storage.js";
import { GITHUB_APP, UnconfiguredGitHubApp, type GitHubApp } from "./github/app-client.js";
import { GITHUB_TOKENS, GitHubTokens } from "./github/github-tokens.js";

import { EXECUTION_CONFIG, SANDBOX_RUNNER, type ExecutionConfig } from "./execution/config.js";
import { SandboxRunner } from "./sandbox/runner.js";
import { EVAL_EXECUTOR, type EvalCaseExecutor } from "./eval/executor.js";
import { MAILER, NoMailer, type Mailer } from "./notifications/mailer.js";
import { WEB_BASE_URL } from "./notifications/notifications.service.js";

/** Webhook secret configured on the GitHub App (null: webhooks are refused). */
export const GITHUB_WEBHOOK_SECRET = Symbol("GITHUB_WEBHOOK_SECRET");

/** Nest injection token for the Temporal client (null when workflows run in-process). */
export const TEMPORAL_CLIENT = Symbol("TEMPORAL_CLIENT");

export interface CoreDeps {
  db: Db;
  verifier: JwtVerifier;
  /** Object storage; routes that need it fail with an error when it is not configured. */
  storage?: Storage;
  /** Model provider; defaults to the free FakeProvider (real calls are opt-in, see main.ts). */
  modelProvider?: ModelProvider;
  budgetLimits?: BudgetLimits;
  /** Signs run-scoped gateway tokens; defaults to a random per-process secret. */
  runTokens?: RunTokens;
  /** Backoff wait between retries; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
  /** Temporal client for durable workflows; without it workflows run in-process (tests). */
  temporalClient?: Client;
  /** GitHub App client; without it GitHub routes explain that the App is not configured. */
  githubApp?: GitHubApp;
  /** Signs git-proxy tokens and install state; API and worker must share the secret. */
  githubTokens?: GitHubTokens;
  githubWebhookSecret?: string;
  /** Sandbox runner (local Docker). Checked when a run starts, not at boot. */
  sandbox?: SandboxRunner;
  execution?: ExecutionConfig;
  /** Evaluation case executor; tests replace the real one (ticket runs). */
  evalExecutor?: EvalCaseExecutor;
  /** Sends notification email; without it the inbox works and email is skipped. */
  mailer?: Mailer;
  /** The web app's address, for links in email (APP_BASE_URL). */
  webBaseUrl?: string;
}

const notConfigured = () => Promise.reject(new Error("object storage is not configured"));
const unconfiguredStorage: Storage = {
  presignPut: notConfigured,
  head: notConfigured,
  delete: notConfigured,
  put: notConfigured,
  presignGet: notConfigured,
};

/** Process-wide dependencies, built in main.ts (or by tests) and shared with every module. */
@Global()
@Module({})
export class CoreModule {
  static forRoot(deps: CoreDeps): DynamicModule {
    return {
      module: CoreModule,
      providers: [
        { provide: DB, useValue: deps.db },
        { provide: JWT_VERIFIER, useValue: deps.verifier },
        { provide: STORAGE, useValue: deps.storage ?? unconfiguredStorage },
        { provide: MODEL_PROVIDER, useValue: deps.modelProvider ?? new FakeProvider() },
        { provide: BUDGET_LIMITS, useValue: deps.budgetLimits ?? DEFAULT_LIMITS },
        {
          provide: RUN_TOKENS,
          useValue: deps.runTokens ?? new RunTokens(randomBytes(32).toString("hex")),
        },
        { provide: TEMPORAL_CLIENT, useValue: deps.temporalClient ?? null },
        { provide: GITHUB_APP, useValue: deps.githubApp ?? new UnconfiguredGitHubApp() },
        {
          provide: GITHUB_TOKENS,
          useValue: deps.githubTokens ?? new GitHubTokens(randomBytes(32).toString("hex")),
        },
        { provide: GITHUB_WEBHOOK_SECRET, useValue: deps.githubWebhookSecret ?? null },
        { provide: EVAL_EXECUTOR, useValue: deps.evalExecutor ?? null },
        { provide: MAILER, useValue: deps.mailer ?? new NoMailer() },
        { provide: WEB_BASE_URL, useValue: deps.webBaseUrl ?? "http://localhost:3000" },
        { provide: SANDBOX_RUNNER, useValue: deps.sandbox ?? new SandboxRunner() },
        {
          provide: EXECUTION_CONFIG,
          useValue: deps.execution ?? {
            sandboxApiUrl: "http://host.docker.internal:3001/api/v1",
            maxTurns: 60,
            timeouts: { prepareMs: 300_000, agentMs: 1_800_000, testMs: 900_000, pushMs: 300_000 },
          },
        },
        {
          provide: GATEWAY_SLEEP,
          useValue: deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))),
        },
      ],
      exports: [
        DB,
        JWT_VERIFIER,
        STORAGE,
        MODEL_PROVIDER,
        BUDGET_LIMITS,
        RUN_TOKENS,
        GATEWAY_SLEEP,
        TEMPORAL_CLIENT,
        GITHUB_APP,
        GITHUB_TOKENS,
        GITHUB_WEBHOOK_SECRET,
        SANDBOX_RUNNER,
        EXECUTION_CONFIG,
        EVAL_EXECUTOR,
        MAILER,
        WEB_BASE_URL,
      ],
    };
  }
}
