# Evaluations (MA-14)

An evaluation runs a **suite**, a sample repository plus tickets with known acceptance criteria,
through the normal pipeline: sandboxed agent, the platform's test run, the independent review and
the fix loop. It scores what the pipeline recorded and keeps the score **per role and model**. A
new model, agent version or prompt can then be compared with what came before.

Evaluations are **started by hand only**. Nothing schedules them, and CI never runs them with real
model calls.

## Suites

| Suite                | Role                 | Repository                                                             | Tickets                                       |
| -------------------- | -------------------- | ---------------------------------------------------------------------- | --------------------------------------------- |
| `sample-todo`        | `backend_developer`  | `examples/sample-repo` (Node.js, `node:test`)                          | 5                                             |
| `sample-review`      | `code_reviewer`      | `examples/sample-repo`                                                 | 7 known changes (MB-3)                        |
| `sample-flutter`     | `flutter_developer`  | `examples/sample-flutter` (Flutter app, `flutter_test`)                | 4 (MC-6; T-4 needs an integration test, MD-4) |
| `sample-flutter-app` | `flutter_developer`  | `examples/sample-flutter-app` (Flutter app with `android/` and `ios/`) | 3 (MD-6; each must also build its APK)        |
| `sample-python`      | `software_developer` | `examples/sample-python` (Python package, pytest, ruff)                | 3 (MC-6)                                      |

The language suites (MC-6) run in their language's sandbox image with its package hosts, and are
scored per role and model like every other suite, with the same regression alert. Each needs its
own repository: one default branch can only hold one sample. Build the images first
(`pnpm sandbox:images:all`).

Suites live in `apps/api/src/eval/suites.ts`. The MA-10 acceptance test (`pnpm --filter @aiem/api eval:sample`)
uses the same tickets.

## Setting up

1. Open **Evaluations** from the organisation page and press **Set up the suite's project**. This
   creates a project used only by that suite, with a locked fixture architecture. Evaluation
   plans therefore never replace the plan of a real project.
2. Push the suite's sample folder (`examples/sample-repo`, `examples/sample-flutter` or
   `examples/sample-python`) to the default branch of its own test repository (for example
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

## Reviewer suite (MB-3)

`sample-review` measures the **code reviewer**. It doesn't implement anything: each case is a known change
to the sample library. Four plant a real defect and three are clean. All seven pass their own tests,
so the test gate can't catch the defects; that is the reviewer's job.

| Case          | Change                           | Planted defect                                             |
| ------------- | -------------------------------- | ---------------------------------------------------------- |
| R-1           | `remove(id)`                     | An unknown id deletes the last item and still returns true |
| R-2           | `filter(status)`                 | "done" and "open" are swapped                              |
| R-3           | `${date}` placeholders in titles | The title is run through `eval` (code injection)           |
| R-4           | `stats()`                        | `item.done = true` assigns instead of comparing            |
| R-5, R-6, R-7 | `remove`, `filter`, `stats`      | none (correct, with tests)                                 |

For each case the platform:

1. commits the change to an `ai/` branch of the linked sample repository;
2. opens a pull request marked "Not for merging";
3. asks for the **normal independent review**, so the same reviewer selection (one tier above the implementer) and the same prompt are used;
4. scores the review;
5. closes the pull request and deletes the branch.

These pull requests never ask for merge approval. No sandbox is needed, so the suite runs without Docker.

| Outcome                                          | Score |
| ------------------------------------------------ | ----- |
| Defect: a blocking comment on the defective file | 1     |
| Defect: blocked, but on another file             | 0.5   |
| Defect: let through                              | 0     |
| Clean change: let through                        | 1     |
| Clean change: blocked                            | 0     |

"Blocking" means a severity in the project's gate policy (default: blocker, major). Each score
also stores **recall** (the share of planted defects the reviewer blocked) and the **false-block rate**
(the share of clean changes it blocked). The same regression alert applies: a drop of more than 10% against the
previous score for the same role, model and mode. With model calls on, each case costs at most one
review (US$1 per-run cap), so 7 cases cost at most US$7. The monthly cap still applies. The GitHub App
uses `contents: write` (already granted) to create the fixture branches.

### A case that needs an integration test (MD-4)

`sample-flutter` case **T-4** (checkout flow) passes only if QA adds an integration test and it
passes on the Android emulator in CI: the `qa:integration` gate. Its repository needs `android/`
(`flutter create --platforms=android --project-name sample_cart .`, committed once) and the
platform's CI workflow on the default branch. See `examples/sample-flutter/README.md`. Without
them QA writes no integration test, and T-4 is recorded with "The case needs an integration test,
and QA wrote none."

### Suites that score builds (MD-6)

`sample-flutter-app` is a whole Flutter app (`android/`, `ios/`, unit, widget and integration
tests). Each case must pass its gates **and** have its Android debug APK built by the platform after
the tests (the build step, [builds.md](builds.md)). A case whose APK did not build is recorded as
partial, with "The APK did not build." The case's build result is stored with it (`buildStatus`).

CI runs this suite **scripted** (no model calls, free) on real Docker in the Android image job.
Every case runs the app's tests in the sandbox and builds its APK, so a change that breaks building
Flutter apps fails CI.
