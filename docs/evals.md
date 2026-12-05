# Evaluations (MA-14)

An evaluation runs a **suite**, a sample repository plus tickets with known acceptance criteria,
through the normal pipeline: sandboxed agent, the platform's test run, the independent review and
the fix loop. It scores what the pipeline recorded and keeps the score **per role and model**. A
new model, agent version or prompt can then be compared with what came before.

Evaluations are **started by hand only**. Nothing schedules them, and CI never runs them with real
model calls.

## Suites

| Suite         | Role                | Repository                                    | Tickets |
| ------------- | ------------------- | --------------------------------------------- | ------- |
| `sample-todo` | `backend_developer` | `examples/sample-repo` (Node.js, `node:test`) | 5       |

Suites live in `apps/api/src/eval/suites.ts`. The MA-10 acceptance test (`pnpm --filter @aiem/api eval:sample`)
uses the same tickets.

## Setting up

1. Open **Evaluations** from the organisation page and press **Set up the suite's project**. This
   creates a project used only by that suite, with a locked fixture architecture. Evaluation
   plans therefore never replace the plan of a real project.
2. Push `examples/sample-repo` to the default branch of a test repository (for example
   `ngcodelabrepo/aiem-sandbox`). Link that repository to the suite's project.
3. As the owner (with MFA), press **Run evaluation**.

When model calls are off (the default), runs are **scripted and free**. They check the
pipeline, not a model, and are scored under the model name `scripted`. When model calls are on, the form
asks you to confirm the cost first. Every case is an ordinary ticket run, so the existing caps
still apply: US$1 per run, US$5 per ticket and US$10 per month, shared with all other work.

Only one evaluation runs per organisation at a time. Cases run one after another, and each one
runs until its fix loop finishes. An evaluation runs inside the API process: if the API
restarts mid-run, the evaluation is marked `interrupted`. Pull requests opened by an evaluation
never wait for merge approval.

## Scoring

| Case outcome                                       | Score                                                          |
| -------------------------------------------------- | -------------------------------------------------------------- |
| Pull request passed every gate with no fix cycle   | 1.0                                                            |
| Passed after fix cycles                            | 1.0 − 0.15 per cycle (minimum 0.5)                             |
| Pull request opened but never passed, or escalated | 0.25                                                           |
| No pull request                                    | 0                                                              |
| Never started (budget spent, sandbox down)         | 0 in the run's overall score; left out of the role/model score |

A role/model score is the mean of its cases. It is stored with the **baseline**: the previous score for the
same suite, role, model and mode.

## Regression alert

The alert fires when a score drops by **more than 10% of its baseline**. For example, 0.80 → 0.72 is
exactly 10% and does not alert; 0.80 → 0.71 does. An alert:

- marks the score `regression` and shows a banner on the organisation page and on **Evaluations**;
- writes an `eval.regression` audit event and logs a warning;
- stays open until the owner acknowledges it (`eval.regression_acknowledged`).

## API

| Method | Path                                              | Permission                   |
| ------ | ------------------------------------------------- | ---------------------------- |
| GET    | `/api/v1/orgs/:orgId/eval-suites`                 | `project:read`               |
| POST   | `/api/v1/orgs/:orgId/eval-suites/:suite/project`  | `project:write`              |
| POST   | `/api/v1/orgs/:orgId/evals` `{ suite, confirm }`  | `budget:change` (owner, MFA) |
| GET    | `/api/v1/orgs/:orgId/evals`, `/evals/:id`         | `project:read`               |
| GET    | `/api/v1/orgs/:orgId/eval-scores?suite=`          | `project:read`               |
| GET    | `/api/v1/orgs/:orgId/eval-alerts`                 | `project:read`               |
| POST   | `/api/v1/orgs/:orgId/eval-scores/:id/acknowledge` | `models:manage` (owner)      |

## Tests

- `src/eval/scoring.test.ts`: the scoring rules and the strictly-more-than-10% threshold.
- `src/eval/eval.e2e.test.ts`: permissions, confirming the cost, scores per role and model,
  regression only within the same series, acknowledging, and interrupted runs. Uses a stand-in
  executor, so it spends nothing.
- `src/eval/eval.sandbox.docker.test.ts` (`pnpm test:sandbox`): the full suite through the real
  pipeline on Docker, scripted.
