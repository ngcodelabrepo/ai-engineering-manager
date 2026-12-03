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

| Gate                                        | Source              | Critical                                                           |
| ------------------------------------------- | ------------------- | ------------------------------------------------------------------ |
| Tests (run by the platform after the agent) | sandbox             | always                                                             |
| Each CI check run on the PR's head commit   | GitHub checks       | by default; a project can make CI advisory or ignore a named check |
| Independent code review                     | latest review round | always                                                             |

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
  required/advisory, ignored checks. Approvers and owners only, with MFA, audited.

CI results arrive by webhook (`check_run`, `check_suite`, `status`) when webhooks are on, and are
read again whenever readiness is asked for.
