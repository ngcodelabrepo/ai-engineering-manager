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
# The SDK's integration_test plugin's Android project, writable for this run (MD-6; the SDK's
# folder points here). Gradle refuses to configure a project folder it cannot write to.
if [ ! -d "$WORKSPACE/.aiem-flutter/integration_test_android" ]; then
  mkdir -p "$WORKSPACE/.aiem-flutter"
  cp -R /opt/flutter-integration-test-android "$WORKSPACE/.aiem-flutter/integration_test_android"
fi
# The Gradle distribution from the warm-up, so the wrapper need not download it again.
if [ -d /opt/gradle-cache/wrapper/dists ] && [ ! -d "$GRADLE_USER_HOME/wrapper/dists" ]; then
  cp -R /opt/gradle-cache/wrapper/dists "$GRADLE_USER_HOME/wrapper/dists"
fi
# Flutter's app template asks Gradle for an 8 GB heap (-Xmx8G), more than the sandbox has: the
# kernel then kills Gradle mid-build. Settings in Gradle's home override the project's, so the
# build gets a heap that fits the sandbox's memory (AIEM_GRADLE_HEAP, default 1536m). The
# Flutter tool's own compiler runs beside it during the build and needs room too.
cat > "$GRADLE_USER_HOME/gradle.properties" <<PROPS
org.gradle.jvmargs=-Xmx${AIEM_GRADLE_HEAP:-1536m} -XX:MaxMetaspaceSize=512m -XX:ReservedCodeCacheSize=192m -XX:+UseSerialGC -XX:+HeapDumpOnOutOfMemoryError -Dfile.encoding=UTF-8 -Djava.io.tmpdir=$WORKSPACE/.tmp
org.gradle.daemon=false
org.gradle.workers.max=1
# File watching needs inotify events the sandbox doesn't deliver reliably; not needed here.
org.gradle.vfs.watch=false
kotlin.compiler.execution.strategy=in-process
kotlin.daemon.jvmargs=-Xmx512m
PROPS
export GRADLE_OPTS="-Dorg.gradle.daemon=false -Dorg.gradle.workers.max=1 -Djava.io.tmpdir=$WORKSPACE/.tmp ${GRADLE_OPTS:-}"
# Kotlin compiles inside Gradle's process: no separate Kotlin daemon to fit into the sandbox.
set +e
env "ORG_GRADLE_PROJECT_kotlin.compiler.execution.strategy=in-process" \
  flutter build apk --debug "$@"
status=$?
# A process killed for lack of memory leaves no message; the sandbox's memory counters say so.
if [ "$status" -ne 0 ] && [ -r /sys/fs/cgroup/memory.events ]; then
  echo "--- aiem: sandbox memory (oom_kill > 0 means the build ran out of memory) ---"
  cat /sys/fs/cgroup/memory.events
  [ -r /sys/fs/cgroup/memory.peak ] && echo "peak bytes: $(cat /sys/fs/cgroup/memory.peak)"
fi
# Flutter shows only Gradle's last words. With AIEM_BUILD_DIAGNOSE=1 a failed build is run again
# by Gradle directly, with its stack trace, so the real cause is in the log.
if [ "$status" -ne 0 ] && [ "${AIEM_BUILD_DIAGNOSE:-}" = "1" ] && [ -x android/gradlew ]; then
  echo "--- aiem: Gradle again with --stacktrace (diagnosis) ---"
  (cd android && env "ORG_GRADLE_PROJECT_kotlin.compiler.execution.strategy=in-process" \
    ./gradlew assembleDebug --stacktrace --info 2>&1 \
    | grep -v "^\s*at org.gradle.internal\|^\s*at java.base" | tail -250)
fi
exit "$status"
