# QA agent (MB-4)

After an agent implements a ticket and the platform's test run passes, a separate **QA agent**
writes tests for the ticket's acceptance criteria on the same branch, in the same sandbox. Then the
platform runs the whole test command again. The result is the **QA gate**.

## A different configuration from the implementer

|              | Implementer                                                  | QA agent                                                                                                                                                |
| ------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instructions | implement the ticket and add tests for the change            | for **each** acceptance criterion, add a test that would fail if it were not met; prefer edge cases; keep a failing test if the implementation is wrong |
| Model        | `feature_implementation` allocation (Tier 2–3 by complexity) | `unit_test_generation` allocation (Tier 2)                                                                                                              |
| Gateway run  | the ticket run                                               | `<ticket run id>:qa`: its own US$1 per-run cap, within the ticket's US$5                                                                                |
| May change   | the repository                                               | **test files only**                                                                                                                                     |

"Test files only" is enforced twice:

1. **The runner** keeps added or changed test files and throws away everything else, including
   deleting an existing test.
2. **The platform** checks the QA commit, with git hooks disabled. If anything outside test files
   is in it, the commit is removed and QA counts as an error.

A test file is one in `test/`, `tests/`, `__tests__/`, `spec/`, `specs/` or `integration_test/`, a `*.test.*` or `*.spec.*` JS/TS
file, `*_test.go|py|dart` or `test_*.py`. The rule lives in `apps/api/src/execution/steps.ts` and
`infra/sandbox/agent-runner.mjs`, and a unit test keeps the two the same.

With model calls off, QA is scripted: it writes no tests, and the suite simply runs again.

## The QA gate and the fix loop

| QA result                                                           | Gate       | What happens                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tests pass                                                          | passed     | –                                                                                                                                                                                                                                                                                                                                 |
| QA's tests fail                                                     | **failed** | The pull request still opens. The fix loop hands the failing output and the QA files to the implementer, like review findings (trigger `qa`). The implementer fixes the **implementation**; it changes a QA test only if that test contradicts the acceptance criteria, and must say so. After a successful fix, the gate passes. |
| QA could not write tests (model stopped, budget, a non-test change) | failed     | Escalated to a person: the implementer can't fix that.                                                                                                                                                                                                                                                                            |
| QA switched off, or a run from before MB-4                          | skipped    | –                                                                                                                                                                                                                                                                                                                                 |

Review findings are fixed first, then QA's, then CI. The fix-cycle limit (`maxFixCycles`) covers
all three. The run page and the ticket trace show the QA result, its files, its model and its cost.
QA spend appears as the role `qa_engineer` on the Costs page.

## Integration tests for Flutter apps (MD-4)

For a Flutter app, QA may also add **integration tests** under `integration_test/` for acceptance
criteria about what a person sees or does across screens (navigation, a whole flow). They drive
the real app with `package:integration_test`, so they need a device:

- **Where they run.** In CI, on an Android emulator: the **Android integration tests** job of the
  platform's Flutter workflow ([ci-workflow.md](ci-workflow.md)). Not in the sandbox: there is no
  device there, and the sandbox's `flutter test` runs `test/` only. Unit and widget tests still
  run in the sandbox (the QA gate above). `flutter analyze` in the sandbox does check that the
  integration tests compile.
- **Only when CI runs them.** QA is told it may write them only when the repository's default
  branch has the platform's workflow; otherwise it is told not to, and covers the criteria with
  widget tests. The run log says which.
- **The dependency.** Integration tests need the `integration_test` package, which is part of the
  Flutter SDK. QA may not edit `pubspec.yaml`, so when it is missing the platform adds exactly
  `integration_test: sdk: flutter` under `dev_dependencies`, in its own commit ("AIEM Platform").
- **The QA integration gate** (`qa:integration`). Present when QA added integration tests, and
  critical when QA is required. Its result is the emulator check's: pending until CI reports, then
  passed or failed. A skipped emulator job counts as failed, since the tests did not run. A
  failure goes to the fix loop like any failing CI check.

This needs no new sandbox image: the guidance reaches QA through the run's task file.

## Switching QA off

QA is **on by default**. To switch it off for a project, set `qa: "off"` in the quality-gate
policy:

```
PUT /api/v1/orgs/:orgId/projects/:projectId/quality-gates   (merge:approve, MFA)
{ "blockingSeverities": ["blocker", "major"], "ciChecks": "required", "ignoredChecks": [], "maxFixCycles": 3, "qa": "off" }
```

Send the whole policy: fields you leave out go back to their defaults.

The sandbox image must include the new runner, so run `pnpm sandbox:images` after pulling.
