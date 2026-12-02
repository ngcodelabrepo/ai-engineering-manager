# AI Engineering Manager

An autonomous AI software development organisation: specialist Claude agents analyse requirements,
propose architecture for human approval, plan tickets, implement, test, review and merge.

The approved architecture and roadmap live in the plan doc (Architecture & Implementation Plan).

## Repository layout

| Path              | What                                                  |
| ----------------- | ----------------------------------------------------- |
| `apps/api`        | NestJS modular monolith (REST + WebSocket), `/api/v1` |
| `apps/web`        | Next.js dashboard                                     |
| `apps/workers`    | Temporal workers (workflows and agent runs)           |
| `apps/mobile`     | Flutter companion app (monitoring and approvals)      |
| `packages/shared` | Domain types and rules shared across TypeScript apps  |
| `docs/tickets`    | Ticket definitions, synced to GitHub Issues           |

## Requirements

- Node 22 (`.nvmrc`) and pnpm 10 (`corepack enable`)
- Flutter stable, for `apps/mobile`

## Local infrastructure

Docker Desktop (or Docker Engine with Compose v2) runs everything the apps depend on:

```sh
cp .env.example .env
pnpm infra:up      # Postgres, Redis, Temporal dev server, SeaweedFS (S3); waits until all are healthy
pnpm infra:down    # stop (data kept)
pnpm infra:reset   # stop and delete all local data
```

| Service             | Address                           |
| ------------------- | --------------------------------- |
| PostgreSQL 17       | `127.0.0.1:5432` (user/db `aiem`) |
| Redis 7             | `127.0.0.1:6379`                  |
| Temporal (gRPC)     | `127.0.0.1:7233`                  |
| Temporal Web UI     | http://127.0.0.1:8233             |
| S3 API (SeaweedFS)  | http://127.0.0.1:9000             |
| SeaweedFS master UI | http://127.0.0.1:9333             |

## Commands

```sh
pnpm install
pnpm build        # all TypeScript apps
pnpm test         # Vitest across the workspace
pnpm lint
pnpm typecheck
pnpm --filter @aiem/api start    # API on :3001 -> GET /api/v1/health

cd apps/mobile && flutter test
```

## API

```sh
pnpm infra:up
pnpm --filter @aiem/api build
DATABASE_URL=postgres://aiem:aiem_local_only@127.0.0.1:5432/aiem pnpm --filter @aiem/api db:migrate
pnpm --filter @aiem/api start   # reads .env values from your shell; see .env.example
```

Every route except `GET /api/v1/health` needs an Auth0 access token for `AUTH0_AUDIENCE`.
Roles are per organisation (owner, admin, approver, viewer); approval-type permissions also
need a multi-factor login. The matrix lives in `apps/api/src/identity/roles.ts`.
Projects (`/api/v1/orgs/:orgId/projects`): create, list, get and update projects; versioned
requirements (`PUT .../requirements/:id` adds a new version, `GET .../history` shows all);
technology preferences per layer with an `isHardConstraint` flag; attachments return a
presigned S3 upload URL so file bodies never pass through the API. After the upload, call
`POST .../attachments/:id/confirm`; the API checks the object exists with the declared size and
marks it `uploaded`. `pnpm --filter @aiem/api attachments:cleanup` removes uploads still
pending after an hour. Every projects write is recorded in the audit log.
Audit log: every important change is appended to `audit.audit_events` in the same transaction
as the change. Rows are hash-chained and the table rejects UPDATE, DELETE and TRUNCATE.
Check the chain with `DATABASE_URL=... pnpm --filter @aiem/api audit:verify`; owners and
admins read it at `GET /api/v1/orgs/:orgId/audit`.
Schema changes: edit `src/db/schema.ts`, then `pnpm --filter @aiem/api db:generate` and commit
the SQL in `apps/api/drizzle`.

Model registry: `GET /api/v1/models` lists providers, model IDs, context windows, prices and
capabilities, seeded on start-up from `apps/api/src/models/seed.ts` (taken from Anthropic's docs).
Tier policies map capability tiers 1-4 to models (in fallback order) and an effort level;
owners override them per organisation at `PUT /api/v1/orgs/:orgId/tier-policies/:tier`.

Allocation: workflows never name a model. They call `AllocationService.allocate()` with the
responsibility (e.g. `feature_implementation`, `code_review`, `solution_architecture`),
complexity and risk; the rules in `apps/api/src/allocation/rules.ts` pick the tier (reviewer
always one tier above the implementer, code writers capped at tier 3, retries raise effort then
tier) and the organisation's tier policy picks the model. Every decision is stored with its
reasons; try one with `POST /api/v1/orgs/:orgId/allocations/preview`.

## Model Gateway and spending

The gateway is the only code that calls Claude. **Real calls are off by default**: unless
`.env` has `AIEM_MODEL_CALLS=on` (plus `ANTHROPIC_API_KEY`), every agent talks to a free fake
model. Before each call the gateway gets the exact prompt size, reserves the worst-case cost and
shrinks `max_tokens` to what the budget allows; it refuses the call (HTTP 402,
`budget_exceeded`) if too little is left. Limits: US$10 a month per organisation, US$1 per agent
run, US$5 per ticket (`AIEM_BUDGET_*`). Alerts at 50%, 80% and 100% go to the audit log.
See spending at `GET /api/v1/orgs/:orgId/costs`.

Workers and sandboxes never hold the API key; they call `POST /api/v1/gateway/messages` with a
short-lived run token. Use prepaid credits with auto-reload off in the Anthropic Console as the
outer limit.

## Agents

Agent roles live in `apps/api/src/agents/roles/` and are stored as versions on start-up: a
changed prompt or output schema becomes a new version, and every run records the version it
used. A run asks the allocation service for a model, calls it through the gateway with the
role's JSON Schema, validates the answer and retries once at higher effort if it doesn't match.

First role: **Product Manager**. On a project page, "Analyse requirements" turns the
requirements into user stories with acceptance criteria, missing requirements, open questions
and risks (`POST /api/v1/orgs/:orgId/projects/:projectId/analysis`). With real model calls on,
the first request returns the worst-case cost and the run starts only after you confirm.

## Architecture discussion

`POST /api/v1/orgs/:orgId/projects/:projectId/architecture` starts the architecture team on a
project: the Solution, Backend and Database architects propose decisions in parallel, the
Technical Lead challenges them, each architect answers once, and the Technical Lead
consolidates the final decisions (options with pros, cons, scalability, performance, security,
operational complexity, cost and compatibility) plus open risks. One round only. Hard-constraint
tech preferences stay as user-selected decisions. With real model calls on, the first request
returns the worst-case total for the 8 steps and needs `confirm: true`.

The discussion runs as a Temporal workflow on the API worker, so a restart resumes it:

```sh
pnpm --filter @aiem/api worker      # alongside the API; needs Temporal (pnpm infra:up)
```

`AIEM_INPROCESS_WORKFLOWS=1` runs it inside the API instead (quick trials only, not durable).

## Web app

```sh
# .env needs AUTH0_CLIENT_SECRET (from the Auth0 dashboard) and AUTH0_SECRET:
#   openssl rand -hex 32
pnpm --filter @aiem/web dev          # http://localhost:3000, API on :3001
```

Log in at http://localhost:3000. Pages are server-rendered; the access token never reaches the
browser. An API `mfa_required` answer sends the user through Auth0 again with MFA
(`acr_values`), then back to the page.

End-to-end tests run without Auth0 in a test-only mode (`AIEM_E2E=1` plus a throwaway key from
`scripts/e2e-keys.mjs`); CI's `Web e2e (Playwright)` job shows the full setup.

## Temporal worker

```sh
pnpm infra:up
pnpm --filter @aiem/workers build
pnpm --filter @aiem/workers start     # worker on the `system` task queue
pnpm --filter @aiem/workers sample    # in a second terminal: runs the sample workflow
TEMPORAL_ADDRESS=127.0.0.1:7233 pnpm --filter @aiem/workers test:integration
```

Watch runs at http://127.0.0.1:8233. Set `OTEL_TRACES_CONSOLE=1` to print spans, or
`OTEL_EXPORTER_OTLP_ENDPOINT` to send them to a tracing backend.

## Workflow

One branch and one pull request per ticket. CI must pass and the owner reviews and merges;
nothing is pushed to `main` directly. Tickets are GitHub Issues created from `docs/tickets/*.json`:

```sh
node scripts/create-issues.mjs docs/tickets/m0.json
```

## Secrets

Never committed. Stored as GitHub environment secrets (dev, staging, production) and injected by
the deploy workflow.
