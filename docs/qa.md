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

A test file is one in `test/`, `tests/`, `__tests__/`, `spec/` or `specs/`, a `*.test.*` or `*.spec.*` JS/TS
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

## Switching QA off

QA is **on by default**. To switch it off for a project, set `qa: "off"` in the quality-gate
policy:

```
PUT /api/v1/orgs/:orgId/projects/:projectId/quality-gates   (merge:approve, MFA)
{ "blockingSeverities": ["blocker", "major"], "ciChecks": "required", "ignoredChecks": [], "maxFixCycles": 3, "qa": "off" }
```

Send the whole policy: fields you leave out go back to their defaults.

The sandbox image must include the new runner, so run `pnpm sandbox:images` after pulling.
