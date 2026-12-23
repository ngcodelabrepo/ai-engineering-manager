#!/bin/sh
# MD-1: builds a debug APK of the Flutter app in the current directory, in the sandbox.
# Gradle's home and Java's temporary files live in the workspace: /tmp and the home are noexec,
# and Gradle runs native helpers it unpacks. Dependencies come from the image's read-only cache
# first, then through the egress proxy.
set -eu
# The image links the SDK's Gradle plugin folder to /workspace, so builds use /workspace.
WORKSPACE=/workspace
export GRADLE_USER_HOME="$WORKSPACE/.gradle"
mkdir -p "$GRADLE_USER_HOME/wrapper" "$WORKSPACE/.tmp"
# Flutter's Gradle plugin, writable for this run (the SDK's folder points here; see the image).
# The folder must be called "gradle": Gradle names the included build after it.
if [ ! -d "$WORKSPACE/.aiem-flutter/gradle" ]; then
  mkdir -p "$WORKSPACE/.aiem-flutter"
  cp -R /opt/flutter-gradle-plugin "$WORKSPACE/.aiem-flutter/gradle"
fi
# The Gradle distribution from the warm-up, so the wrapper need not download it again.
if [ -d /opt/gradle-cache/wrapper/dists ] && [ ! -d "$GRADLE_USER_HOME/wrapper/dists" ]; then
  cp -R /opt/gradle-cache/wrapper/dists "$GRADLE_USER_HOME/wrapper/dists"
fi
export GRADLE_OPTS="-Dorg.gradle.daemon=false -Dorg.gradle.workers.max=2 -Djava.io.tmpdir=$WORKSPACE/.tmp ${GRADLE_OPTS:-}"
# Kotlin compiles inside Gradle's process: no separate Kotlin daemon to fit into the sandbox.
set +e
env "ORG_GRADLE_PROJECT_kotlin.compiler.execution.strategy=in-process" \
  flutter build apk --debug "$@"
status=$?
# Flutter shows only Gradle's last words. With AIEM_BUILD_DIAGNOSE=1 a failed build is run again
# by Gradle directly, with its stack trace, so the real cause is in the log.
if [ "$status" -ne 0 ] && [ "${AIEM_BUILD_DIAGNOSE:-}" = "1" ] && [ -x android/gradlew ]; then
  echo "--- aiem: Gradle again with --stacktrace (diagnosis) ---"
  (cd android && env "ORG_GRADLE_PROJECT_kotlin.compiler.execution.strategy=in-process" \
    ./gradlew assembleDebug --stacktrace --info 2>&1 \
    | grep -v "^\s*at org.gradle.internal\|^\s*at java.base" | tail -250)
fi
exit "$status"
