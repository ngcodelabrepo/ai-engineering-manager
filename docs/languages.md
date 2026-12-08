# Languages (MC-1)

Every project runs with one **language profile**. The profile says how to recognise the
language, how the platform tests a change, which sandbox image runs it, and which package hosts
that sandbox may reach. Runs, fix cycles and QA all use the project's profile.

| Language             | Recognised by (root file)                         | Test command                                                                                                                                                         | Image                       | Package hosts                        |
| -------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------ |
| Dart / Flutter       | `pubspec.yaml`                                    | `flutter pub get && flutter test` when the pubspec uses the Flutter SDK, else `dart pub get && dart test`                                                            | `aiem/sandbox-dart:1`       | `pub.dev`, `storage.googleapis.com`  |
| Go                   | `go.mod`                                          | `go test ./...`                                                                                                                                                      | `aiem/sandbox-go:1`         | `proxy.golang.org`, `sum.golang.org` |
| Python               | `pyproject.toml`, `requirements*.txt`, `setup.py` | `uv sync --frozen && uv run pytest` with `uv.lock`; else `pip install -r requirements.txt [-r requirements-dev.txt]`, then pytest; else `pip install .`, then pytest | `aiem/sandbox-python:1`     | `pypi.org`, `files.pythonhosted.org` |
| TypeScript / Node.js | `package.json`                                    | `pnpm`/`npm` install (lockfile decides), then `test` from `scripts.test`                                                                                             | `aiem/sandbox-typescript:1` | `registry.npmjs.org`                 |

Detection checks the rows in this order: a Flutter app or a Go service often carries a
`package.json` for tooling, so `package.json` counts last. Override an image name with
`AIEM_SANDBOX_IMAGE_<LANGUAGE>` (for example `AIEM_SANDBOX_IMAGE_DART`).

## Static analysis (MC-4)

After the tests pass, the platform runs the profile's analyser in the same sandbox and records the
result on the run (the **Static analysis** gate; see [review-and-gates.md](review-and-gates.md)).

| Language       | Analyser                                                    | Skipped when                                  |
| -------------- | ----------------------------------------------------------- | --------------------------------------------- |
| TypeScript     | the project's `lint` script (`pnpm lint` or `npm run lint`) | `package.json` has no `scripts.lint`          |
| Dart / Flutter | `flutter analyze` (Flutter packages) or `dart analyze`      | never                                         |
| Python         | `ruff check --no-cache .` (ruff is in the image)            | no `ruff.toml`, `.ruff.toml` or `[tool.ruff]` |
| Go             | `go vet ./...`                                              | never                                         |

## When the language is decided

- **Linking a repository** reads the names of the default branch's root files (a read-only token
  for that one repository) and records the language as _detected_.
- **Nothing recognisable** leaves it empty; runs use TypeScript, as every run did before MC-1.
- **Links made before MC-1** are detected at their next run and remembered.
- **An admin can override it** on the project's repository page (or
  `PUT /orgs/:orgId/projects/:projectId/repository/language` with `{ "language": "python" }`).
  It needs `integrations:manage` with MFA, because the language decides the image and the hosts a
  run may reach. `{ "language": null }` goes back to detection. Each change is audited
  (`github.repository_language_set`).

## Images

Every image builds on the shared base (`pnpm sandbox:images` builds it). `pnpm sandbox:images:all`
builds every language.

| Language       | Build                        | What's inside                                                                                                                                                                                                                          |
| -------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TypeScript     | `pnpm sandbox:images`        | Node, pnpm                                                                                                                                                                                                                             |
| Dart / Flutter | `pnpm sandbox:images:dart`   | Flutter stable (pinned), everything `flutter test` needs built in                                                                                                                                                                      |
| Python         | `pnpm sandbox:images:python` | Python 3 from Debian, pytest and uv (pinned). pip installs into the run's home; uv's environment lives there too                                                                                                                       |
| Go             | `pnpm sandbox:images:go`     | Go from the official image (pinned). Modules only from `proxy.golang.org`, checked against `sum.golang.org`; no toolchain downloads, no cgo. Test binaries run from the workspace (`GOTMPDIR`), since `/tmp` and the home are `noexec` |

## Refusals

A run or evaluation of a language whose image isn't built here is refused before anything starts:

> Go projects need the sandbox image aiem/sandbox-go:1: run "pnpm sandbox:images && pnpm
> sandbox:images:go".

(code `language_unsupported`, HTTP 503). A repository without a test command for its language
fails the run with the hint of what is missing (for example `pubspec.yaml`).

## Package hosts

Unless `AIEM_SANDBOX_ALLOW_HOSTS` is set, a run may reach its profile's package hosts plus the
platform API. Setting `AIEM_SANDBOX_ALLOW_HOSTS` (comma-separated) replaces the profile hosts for
every language; an empty value allows no package hosts at all.

## Implementers (MC-5)

Each language has an **implementer configuration**, versioned like every agent role (seeded into
`agents.agent_role_versions`; a run records the role and version it used, shown on the run page
and in the trace). Allocation is unchanged: Tier 2–3 by the ticket's complexity, the reviewer one
tier above.

| Configuration        | Languages              | Adds                                                                                                                                                 |
| -------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `flutter_developer`  | Dart / Flutter         | sound null-safe Dart, small widgets with logic outside them, disposal, `mounted` checks, flutter_test unit and widget tests, `flutter analyze` clean |
| `software_developer` | TypeScript, Python, Go | the language's idioms and the project's conventions                                                                                                  |

Every ticket of a project runs with the configuration for the project's language. The agent also
gets the **locked architecture decisions** (now including `state_management` and `routing`, for
example Riverpod and GoRouter) and is told to follow them rather than introduce a second approach.
QA gets the language's test conventions (for Flutter: `*_test.dart` under `test/`, `testWidgets`;
`integration_test/` counts as tests), and the code reviewer gets the language's review points.
The planner can assign `flutter_developer` to tickets in a Dart / Flutter app.
