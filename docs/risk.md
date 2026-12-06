# Change risk (MB-7)

Every agent pull request is rated **low**, **medium** or **high** from three things: what it
touches, how big it is, and the ticket's complexity. The **highest** rule that applies sets the
level, and every rule that applied is listed as a reason. Approvers see it on the run page and the
ticket trace. Autonomous mode (MB-8) will only ever merge **low**-risk changes on its own.

## Default rules

| Rule                        | Level                                   | Matches (globs on the file path)                                                                                                 |
| --------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Database migrations         | high                                    | `**/migrations/**`, `**/drizzle/*.sql`, `**/migrate/**`, `**/*.sql`                                                              |
| Authentication and security | high                                    | `**/auth/**`, `**/identity/**`, `**/security/**`, `**/*auth*`, `**/*session*`, `**/*permission*`, `**/*crypto*`, `**/*password*` |
| CI and infrastructure       | high                                    | `.github/**`, `.gitlab-ci.yml`, `infra/**`, `**/terraform/**`, `**/*.tf`, Dockerfiles, `docker-compose*.yml`                     |
| Secrets and environment     | high                                    | `**/.env*`, `**/*.pem`, `**/*.key`, `**/*.p12`, `**/*secret*`                                                                    |
| Dependencies                | medium                                  | manifests and lockfiles: npm, pnpm, yarn, pub, Go, Python, Ruby, PHP, Gradle, CocoaPods, Cargo                                   |
| Size (lines)                | medium above 300, high above 800        | lines added + removed                                                                                                            |
| Size (files)                | medium above 15, high above 40          | files changed                                                                                                                    |
| Ticket complexity           | low → low, medium → medium, high → high | the ticket's estimate                                                                                                            |

Globs match the **whole path**, ignoring case: `*` stays within a folder, `**` spans folders, and
`?` is one character.

## Where it comes from

- **Which files and how many lines**: GitHub's list of the pull request's files, at its current
  commit.
- **When GitHub can't be reached**: the platform uses the file paths the agent reported. It judges
  those on names only, with no line counts, and says so in a note.
- **How often**: each commit is assessed once per version of the rules. A new commit (for
  example, after a fix cycle) or a rules change triggers a fresh assessment the next time the
  gates refresh. A merged or closed run keeps its last assessment.
- **If assessment fails**: the gates are never blocked by it.

## Per-project rules

Open a project, then **Change risk rules**. Everyone can read the rules. Owners and approvers can edit them
as JSON, with multi-factor sign-in, or reset them to the defaults. Every change is audited
(`risk.rules_changed`). Through the API:

| Method | Path                                                   | Permission            |
| ------ | ------------------------------------------------------ | --------------------- |
| GET    | `/api/v1/orgs/:orgId/projects/:projectId/risk-rules`   | `project:read`        |
| PUT    | same, body `{ "rules": { … } }` or `{ "reset": true }` | `merge:approve` (MFA) |
| GET    | `/api/v1/orgs/:orgId/ticket-runs/:runId/risk`          | `project:read`        |

Merge readiness (`…/merge-readiness`) and the ticket trace also include `risk`.

Rules are validated:

- up to 50 patterns, each with a name, a level of `medium` or `high`, and 1–50 globs;
- size thresholds are whole numbers, with "high" at least "medium";
- each complexity maps to a level.
