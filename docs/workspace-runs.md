# Workspace runs (agents implementing tickets)

A **ticket run** hands one ready ticket to an agent. Everything happens in one sandbox
([sandbox.md](sandbox.md)); the platform checks the work itself before anything reaches GitHub.

```
Run agent (plan page)
  → allocation picks the model (feature_implementation, by complexity; implementers ≤ Tier 3)
  → sandbox opens; run-scoped credentials written to /run/aiem (files, never env vars)
  → prepare:   clone the linked repo through the git proxy, branch ai/<ticket>/<slug>
  → implement: Claude Agent SDK works on the ticket and runs the tests; changes are committed
  → verify:    the PLATFORM runs the project's test command again (the agent's word is not enough)
  → push:      the ai/ branch, through the git proxy (this run may push only under ai/<ticket>/)
  → pull request opened by the GitHub App; ticket moves to "review pending"
```

Failures at any step stop the run with a reason on the run page, push nothing, and put the
ticket back to **ready** so it can be tried again (attempt 2 gets a new branch, and the
allocation steps effort up).

## What keeps it contained

| Concern                      | How                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model spend                  | The agent's only model endpoint is the gateway's Anthropic-compatible API (`/api/v1/gateway/anthropic`). Its run token names the allocated models; the agent cannot pick another. Every call reserves the worst case, fits `max_tokens` to the run/ticket/month budget, and is recorded. When the budget is spent the agent gets a permission error and stops. |
| Internet from the model side | Server-side tools (web search, web fetch, code execution, MCP connectors) are stripped from every request, and the agent's WebFetch/WebSearch tools are disabled.                                                                                                                                                                                              |
| Network from the sandbox     | Only the package registry and the platform API (gateway and git proxy) through the run's egress proxy.                                                                                                                                                                                                                                                         |
| Repository                   | Clone and push through the git proxy only; push token limited to `refs/heads/ai/<ticket>/`. `main` cannot be touched.                                                                                                                                                                                                                                          |
| Credentials                  | Gateway and git tokens are short-lived, run-scoped files in `/run/aiem` (mode 0400, in memory). No platform secret enters the sandbox.                                                                                                                                                                                                                         |
| Repository-supplied config   | The agent never loads settings, hooks or `CLAUDE.md` from the repository it changes.                                                                                                                                                                                                                                                                           |
| Retries                      | A run is not retried automatically (it spends money and pushes code); a person starts the next attempt.                                                                                                                                                                                                                                                        |

## Cost

With model calls **off** (default) a run is a free **scripted** pipeline check: it records the
ticket in `AIEM_RUNS.md`, runs the tests, pushes and opens a real pull request.

With model calls **on**, starting a run asks for confirmation with the maximum it may spend:
the per-run cap (`AIEM_BUDGET_RUN_USD`, default US$1) within what the ticket has left
(`AIEM_BUDGET_TICKET_USD`, default US$5) and the month (`AIEM_BUDGET_MONTHLY_USD`, default US$10).
A US$1 run fits small tickets on Sonnet; larger tickets may need a higher per-run cap.

## Requirements on your machine

- Docker Desktop running, images built: `pnpm sandbox:images`
- The GitHub App configured and installed ([github-app.md](github-app.md)), repo linked to the project
- The API and worker running (`pnpm --filter @aiem/api dev` and `... worker`); the sandbox reaches the
  API at `http://host.docker.internal:<PORT>/api/v1` (override with `AIEM_SANDBOX_API_URL`)

## Acceptance evaluation (MA-10): 3 of 5 sample tickets

`examples/sample-repo` is a tiny dependency-free to-do library. The evaluation seeds five
independent tickets (remove, toggle, filter, validate, stats), runs each with the real agent,
and expects at least three passing pull requests.

**It spends real credits: at most the per-run cap per ticket (US$5 in total by default).**

1. Put the sample on the test repository's default branch (your own git, once):
   ```
   git clone https://github.com/ngcodelabrepo/aiem-sandbox.git /tmp/aiem-sandbox
   cp -R examples/sample-repo/. /tmp/aiem-sandbox/
   cd /tmp/aiem-sandbox && git add -A && git commit -m "Sample to-do library" && git push
   ```
2. In `.env`: `AIEM_MODEL_CALLS=on` and `ANTHROPIC_API_KEY` set (Console credits, auto-reload off).
3. Run it:
   ```
   pnpm sandbox:images
   pnpm --filter @aiem/api eval:sample
   ```
   It prints each ticket's result, pull request and cost, and the total.
4. Set `AIEM_MODEL_CALLS=off` again afterwards.

The pull requests stay open in `aiem-sandbox` for you to look at; close them when done.
