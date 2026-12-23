# Builds (Milestone D)

Flutter app projects get real builds, not only tests. This page grows with each MD ticket.

## Android build image (MD-1)

`pnpm sandbox:images:android` builds `aiem/sandbox-android:1`: the Flutter image plus OpenJDK 17
and the Android SDK (command-line tools pinned by version and SHA-256, licences accepted at build
time). It is **linux/amd64 only**, because the Android SDK's host tools (aapt2 and friends) exist
for x86-64 Linux only. On an Apple-silicon Mac, Docker Desktop runs it through emulation: slower,
same result. The script therefore also builds amd64 variants of the base and Flutter images
(`aiem/sandbox-base:1-amd64`, `aiem/sandbox-dart:1-amd64`). The image is several GB.

Same hardening as every sandbox image: unprivileged user 10001, read-only root, no capabilities.

**Warm-up.** At build time the image builds Flutter's own app template once. That installs exactly
the Android platform, build-tools and NDK the template asks for, the Gradle distribution, and the
Android Gradle plugin's dependencies. Nothing is installed into the SDK while a run works.

**Building.** Runs build with `aiem-flutter-build-apk` (in the image), which runs
`flutter build apk --debug` with:

- Gradle's home in the run's workspace (`/tmp` and the home are `noexec`, and Gradle runs native
  helpers it unpacks), seeded with the warmed Gradle distribution;
- the warmed dependencies as Gradle's read-only cache (`GRADLE_RO_DEP_CACHE`), so most builds
  download nothing;
- no Gradle daemon, one worker, no file watching, and Kotlin compiling inside Gradle's process;
- a Gradle heap that fits the sandbox (`AIEM_GRADLE_HEAP`, default 1536m; the Flutter tool's compiler runs beside it), set in Gradle's home so it
  overrides the template's `-Xmx8G`, which made the kernel kill Gradle in a 4 GB sandbox.
- a writable copy of Flutter's own Gradle plugin. It is an included build inside the SDK, and
  Gradle writes its `.gradle` and `build` folders next to it; the image moves the warmed plugin to
  `/opt/flutter-gradle-plugin` and links the SDK's folder to `/workspace/.aiem-flutter/gradle` (the folder must be named `gradle`: Gradle names the included build after it),
  which the helper fills for each run.

A build gets more room than a test run: 6 GB of memory and 4096 processes, and its workspace is
**on disk** rather than in memory. Other sandboxes keep `/workspace` in tmpfs, where everything
written counts as memory; an Android build writes gigabytes of Gradle caches and outputs, which
made the kernel kill it. The disk workspace is removed with the sandbox.
Anything it still downloads goes through the egress proxy, to the Dart hosts plus `dl.google.com`,
`maven.google.com`, Maven Central (`repo.maven.apache.org`, `repo1.maven.org`), the Gradle plugin
portal (`plugins.gradle.org`, `plugins-artifacts.gradle.org`) and Gradle's distribution hosts
(`services.gradle.org`, `downloads.gradle.org`). See `ANDROID_BUILD` in
`apps/api/src/execution/languages.ts`.

**Tests.** `apps/api/src/sandbox/android.sandbox.docker.test.ts` checks the hardening and builds a
debug APK of a freshly created Flutter app as the sandbox user, through the allow-list. CI runs it
in its own job (`Android build image`), with `AIEM_REQUIRE_ANDROID_IMAGE=1`.

## Build step and artifacts (MD-2)

For a **Flutter app** (a Dart project with an `android/` folder at the root), the platform builds a
debug APK after the tests, QA and static analysis, in the same sandbox. Such a run uses the Android
build image from the start (it has Flutter too), with the build's hosts and room. Projects that
are not apps are unaffected; their build is recorded as skipped with the reason.

**Gate.** `build` in a project's quality gates (`PUT …/quality-gates`): `required` (a failing build
blocks the merge and goes to the fix loop, after QA and analysis findings and before CI),
`advisory` (the default: shown, never blocking) or `off` (no build; the run uses the plain Flutter
image). A failing build never stops the pull request from opening.

**Artifacts.** A built APK goes to object storage (`builds/<org>/<run>/<id>/app-debug.apk`) with
its size, SHA-256 and the commit it was built from. It is kept for `AIEM_BUILD_RETENTION_DAYS`
(default 14); an hourly job removes expired files and keeps the record. The run page lists the
builds; **Download** asks the API for a link valid for 15 minutes (organisation members only).
The pull request gets a comment with the size, checksum and a link to the run page (never to the
file itself). The run records the build's status, output and duration, also shown in the trace.

| Setting                     | Default | What                     |
| --------------------------- | ------- | ------------------------ |
| `AIEM_BUILD_TIMEOUT_MIN`    | 30      | Time limit for one build |
| `AIEM_BUILD_RETENTION_DAYS` | 14      | Days a build is kept     |

API: `GET /orgs/:orgId/ticket-runs/:runId/builds`, `GET /orgs/:orgId/builds/:id/download`.
