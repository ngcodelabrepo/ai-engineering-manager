# Independent review and quality gates

After an agent's ticket run opens a pull request, the platform submits it for **independent
review** and keeps a set of **quality gates** up to date. The merge service (MA-13) merges only
when every critical gate has passed; the same verdict is published on GitHub as the commit
status `aiem/quality-gates`, so branch protection can enforce it too.

## The reviewer

- A different agent role (`code_reviewer`), not the implementer, with its own run and model call.
- **One tier above the implementation** (allocation rules): Tier 2 code → Tier 3 reviewer,
  Tier 3 code → Tier 4 reviewer. Implementers are capped at Tier 3, so a stronger reviewer always
  exists; if code ever ran at Tier 4, a person must approve.
- Sees the ticket and its acceptance criteria, the locked architecture, the PR diff and the
  platform's own test run. Reviews correctness, maintainability, architecture compliance,
  security, performance, error handling, tests, readability, dependencies, compatibility.
- Every comment has a **severity** (blocker, major, minor, suggestion), a category and, where it
  can, a file and line. Comments are posted on the pull request (inline where GitHub accepts the
  line); the platform's record is the source of truth.
- The outcome is checked against the comments: blocking findings are never "approved", and
  "changes requested" needs a blocking finding.

## Gates

| Gate                                                                                  | Source                | Critical                                                                     |
| ------------------------------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------- |
| Tests (run by the platform after the agent)                                           | sandbox               | always                                                                       |
| Each CI check run on the PR's head commit                                             | GitHub checks         | by default; a project can make CI advisory or ignore a named check           |
| Each check the commit's platform CI workflow declares but has not reported            | GitHub checks         | pending until it reports ([ci-workflow.md](ci-workflow.md), MD-3)            |
| Independent code review                                                               | latest review round   | always                                                                       |
| QA tests (acceptance criteria, MB-4)                                                  | sandbox               | when QA is required (default)                                                |
| QA integration tests (Flutter, MD-4): present when QA added `integration_test/` files | the CI emulator check | when QA is required ([qa.md](qa.md#integration-tests-for-flutter-apps-md-4)) |
| Static analysis (MC-4)                                                                | sandbox               | when analysis is `required`; default `advisory` (shown, not blocking)        |
| Android build (MD-2, Flutter apps)                                                    | sandbox               | when build is `required`; default `advisory`                                 |

**Static analysis (MC-4).** After the tests pass, the platform runs the language's analyser in the
same sandbox: `flutter analyze` / `dart analyze`, the project's `lint` script (TypeScript), `ruff
check` when ruff is configured (Python), `go vet ./...` (Go). A repository without an analyser is
**skipped with the reason** (never blocking). The policy is `analysis`: `required` (findings block
the merge and go to the fix loop, like failing QA tests), `advisory` (shown only; the default, so
existing projects are not blocked by lint they never enforced) or `off`. Findings never stop the
pull request from opening. See [languages.md](languages.md).

The review gate fails while the latest round has an unresolved comment of a blocking severity
(default: blocker and major; **blocker always blocks**), when the round was rejected, or when it
failed. Pending gates wait; failed gates block.

## People

- **Resolve**: mark a non-blocking comment fixed (project writers).
- **Waive**: accept a blocking comment without a fix, with a reason. Approvers and owners only,
  with MFA, audited.
- **Request another review**: a new round (after fixes, MA-12). Asks for cost confirmation when
  model calls are on.
- **Gate settings** (`PUT /orgs/:org/projects/:project/quality-gates`): blocking severities, CI
  required/advisory, ignored checks, `qa` (required/off), `analysis` (required/advisory/off), `build` (required/advisory/off).
  Approvers and owners only, with MFA, audited.

CI results arrive by webhook (`check_run`, `check_suite`, `status`) when webhooks are on, and are
read again whenever readiness is asked for.

## Fix loop and escalation (spec 10.4)

When a review round requests changes (an unresolved blocking comment), QA's tests fail, required
static analysis has findings, or a critical CI check fails, the ticket run does not stop there
(in that order of priority):

1. **Fix cycle**: a new sandbox checks out the run's own `ai/` branch; the agent gets exactly the
   open findings (each comment with its file, line and suggestion, the failed checks, and why the
   previous attempt failed, if it did) and fixes them.
2. The platform re-runs the tests. If they fail, nothing is pushed and the cycle counts as failed.
   Otherwise it re-runs the static analysis too and records the new result.
3. Otherwise the fix is pushed to the same pull request and a **new review round** starts.
4. Repeat until every gate passes, or only CI is still running.

The loop **escalates to a person** (ticket → **Blocked**) when:

- the gates still fail after the project's limit of fix cycles (`maxFixCycles`, default **3**,
  0–10, set with the other gate settings; 0 switches automatic fixes off);
- the reviewer **rejected** the change (a new implementation is needed);
- a review could not be completed;
- with model calls on, the ticket's budget is spent.

The run records a **summary**: why it stopped, every open finding and failed check, and what each
fix cycle did (pushed commit and review verdict, or why it failed). It is shown on the run page
and posted on the pull request. A person then fixes it on the branch, waives acceptable findings,
or **unblocks** the ticket (back to ready) and starts a new run.

Every cycle spends at most the per-run cap for the fix and one for its review; the per-ticket
cap (default US$5) bounds the whole loop.
