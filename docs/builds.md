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
- no Gradle daemon, at most two workers, and Kotlin compiling inside Gradle's process.

A build gets more room than a test run: 4 GB of memory, 2048 processes and a 6 GB workspace.
Anything it still downloads goes through the egress proxy, to the Dart hosts plus `dl.google.com`,
`maven.google.com`, Maven Central (`repo.maven.apache.org`, `repo1.maven.org`), the Gradle plugin
portal (`plugins.gradle.org`, `plugins-artifacts.gradle.org`) and Gradle's distribution hosts
(`services.gradle.org`, `downloads.gradle.org`). See `ANDROID_BUILD` in
`apps/api/src/execution/languages.ts`.

**Tests.** `apps/api/src/sandbox/android.sandbox.docker.test.ts` checks the hardening and builds a
debug APK of a freshly created Flutter app as the sandbox user, through the allow-list. CI runs it
in its own job (`Android build image`), with `AIEM_REQUIRE_ANDROID_IMAGE=1`.
