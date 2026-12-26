# CI workflow for Flutter repositories (MD-3)

The platform can propose a GitHub Actions workflow for a Flutter repository. It is **only ever a
pull request**: the platform writes `.github/workflows/aiem-flutter.yml` on an `ai/ci/…` branch
and opens a PR, and a person reviews and merges it. Nothing merges it automatically, and the
platform never edits a repository's existing workflow files.

## What it runs

On every pull request (and by hand from the Actions tab):

| Job (= check name)            | Runner       | What it does                                                                                                |
| ----------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------- |
| `Analyze and test`            | ubuntu       | `flutter pub get`, `flutter analyze`, `flutter test` (when there is a `test/` folder)                       |
| `Android integration tests`   | ubuntu       | Builds the debug APK (uploaded), then `flutter test integration_test` on an API 34 emulator (KVM)           |
| `iOS build (no code signing)` | macos-latest | `flutter build ios --release --no-codesign`; the unsigned `Runner.app` is uploaded as `Runner-unsigned.zip` |

- With no `integration_test/` folder the emulator is not started. The job notes that and passes.
  QA writes integration tests for Flutter apps whose default branch has this workflow, and their
  result is the QA integration gate ([qa.md](qa.md#integration-tests-for-flutter-apps-md-4)).
- The iOS job is optional (untick it when proposing). macOS runners cost ten times the minutes of
  Linux ones.
- Flutter: the exact version under `environment: flutter:` in the repository's `pubspec.yaml`,
  when there is one; otherwise the latest stable release. (It used to be pinned to the sandbox's
  version, which broke apps made by a newer Flutter: their pubspec needs a newer Dart.) To pin
  one, add it to `pubspec.yaml` and propose again, or edit `flutter-version:` in the file.
- Actions are pinned to commit SHAs.
- Uploaded builds are kept 14 days.

## Proposing it

**Project → Repository → CI workflow → Propose the CI workflow** (admins and owners, with MFA), or
`POST /orgs/:org/projects/:project/repository/ci-workflow` with
`{ "ios": true, "alongsideExisting": false }`. `GET` on the same path shows whether it is proposed
or installed.

It is refused when:

- the repository is not Flutter (`not_flutter`);
- the file is already on the default branch (`already_installed`);
- an earlier proposal is still open (`already_proposed`);
- the repository has **its own workflows** (`has_own_workflow`). It is left alone unless an admin
  ticks "Add it alongside the repository's own workflows". Even then, only the new file is added.

## How it feeds the gates

GitHub names each check run after its job, and every check run on a PR's head commit is already
a CI gate ([review-and-gates.md](review-and-gates.md)). The workflow's
`# aiem-checks: …; …` line lists its jobs. When a Flutter run's commit contains the file, the
gates also **wait** for each listed check that has not reported yet, so a check that never ran
can't pass by its absence. If you rename or remove a job, edit that line too. A project can still
make CI advisory or ignore a named check in its gate settings.

## Artifacts on the run page

The run page lists what the repository's Actions runs uploaded for the run's commit (the APK and
the unsigned iOS app), with a link to the Actions run where people signed in to GitHub can download
them. `GET /orgs/:org/ticket-runs/:run/ci-artifacts` returns the same list.

## Repository settings that block it

GitHub's **"Require actions to be pinned to a full-length commit SHA"** (Settings → Actions →
General) also applies to the actions that other actions use. `subosito/flutter-action` uses
`actions/cache` by tag, so with that setting on, every Flutter job fails at "Set up job" with
"actions/cache@v5 is not allowed … must be pinned". Leave it off. The workflow already pins every
action it uses to a commit SHA.

## GitHub App permissions it needs

Two permissions the App did not need before (see [github-app.md](github-app.md#changing-the-apps-permissions-later)):

- **Workflows: Read and write.** GitHub refuses to let an App write anything under
  `.github/workflows` without it, even on a branch. Without it, proposing fails with
  `workflows_permission_missing`.
- **Actions: Read-only**, to list a run's artifacts. Without it, the run page says so. Nothing
  else is affected.

## Not yet

- GitHub Actions does not run on this account until its billing is fixed. The proposal and gates
  work regardless; the checks simply stay pending.
- Signed iOS builds and store uploads are out of scope.
