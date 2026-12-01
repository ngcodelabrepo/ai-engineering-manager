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
pnpm infra:up      # Postgres, Redis, Temporal dev server, MinIO; waits until all are healthy
pnpm infra:down    # stop (data kept)
pnpm infra:reset   # stop and delete all local data
```

| Service         | Address                                   |
| --------------- | ----------------------------------------- |
| PostgreSQL 17   | `127.0.0.1:5432` (user/db `aiem`)         |
| Redis 7         | `127.0.0.1:6379`                          |
| Temporal (gRPC) | `127.0.0.1:7233`                          |
| Temporal Web UI | http://127.0.0.1:8233                     |
| MinIO S3 API    | http://127.0.0.1:9000                     |
| MinIO console   | http://127.0.0.1:9001 (`aiem` / see .env) |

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

## Workflow

One branch and one pull request per ticket. CI must pass and the owner reviews and merges;
nothing is pushed to `main` directly. Tickets are GitHub Issues created from `docs/tickets/*.json`:

```sh
node scripts/create-issues.mjs docs/tickets/m0.json
```

## Secrets

Never committed. Stored as GitHub environment secrets (dev, staging, production) and injected by
the deploy workflow.
