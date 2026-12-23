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
# Flutter's app template asks Gradle for an 8 GB heap (-Xmx8G), more than the sandbox has: the
# kernel then kills Gradle mid-build. Settings in Gradle's home override the project's, so the
# build gets a heap that fits the sandbox's memory (AIEM_GRADLE_HEAP, default 2560m).
cat > "$GRADLE_USER_HOME/gradle.properties" <<PROPS
org.gradle.jvmargs=-Xmx${AIEM_GRADLE_HEAP:-2560m} -XX:MaxMetaspaceSize=768m -XX:ReservedCodeCacheSize=256m -XX:+HeapDumpOnOutOfMemoryError -Dfile.encoding=UTF-8 -Djava.io.tmpdir=$WORKSPACE/.tmp
org.gradle.daemon=false
org.gradle.workers.max=2
kotlin.compiler.execution.strategy=in-process
kotlin.daemon.jvmargs=-Xmx768m
PROPS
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
