# Android build sandbox image (MD-1, docs/builds.md). Build: pnpm sandbox:images:android
# The Flutter image plus a JDK and the Android SDK, so `flutter build apk` runs in the sandbox.
# linux/amd64 only: the Android SDK's host tools (aapt2, ...) exist for x86-64 Linux only. On an
# Apple-silicon Mac Docker Desktop runs it through emulation (slower, same result).
ARG BASE_IMAGE=aiem/sandbox-dart:2
FROM ${BASE_IMAGE}
# Pinned: Android command-line tools (checked against its published SHA-256).
ARG CMDLINE_TOOLS_VERSION=11076708
ARG CMDLINE_TOOLS_SHA256=2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258
USER root
# Dependencies downloaded while warming up; read-only at run time (Gradle's read-only cache).
ENV ANDROID_HOME=/opt/android-sdk \
    ANDROID_SDK_ROOT=/opt/android-sdk \
    JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 \
    GRADLE_RO_DEP_CACHE=/opt/gradle-cache/caches
RUN apt-get update \
 && apt-get install -y --no-install-recommends openjdk-17-jdk-headless \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p "${ANDROID_HOME}/cmdline-tools" \
 && curl -fsSL -o /tmp/tools.zip \
      "https://dl.google.com/android/repository/commandlinetools-linux-${CMDLINE_TOOLS_VERSION}_latest.zip" \
 && echo "${CMDLINE_TOOLS_SHA256}  /tmp/tools.zip" | sha256sum -c - \
 && unzip -q /tmp/tools.zip -d "${ANDROID_HOME}/cmdline-tools" \
 && mv "${ANDROID_HOME}/cmdline-tools/cmdline-tools" "${ANDROID_HOME}/cmdline-tools/latest" \
 && rm /tmp/tools.zip \
 && yes | "${ANDROID_HOME}/cmdline-tools/latest/bin/sdkmanager" --licenses >/dev/null \
 && "${ANDROID_HOME}/cmdline-tools/latest/bin/sdkmanager" --install platform-tools >/dev/null
# The SDK packages Flutter's app template uses (seen in its warm-up build), installed up front in
# their own layer, retried: a dropped download then costs one retry, not the whole build.
# (Each package quoted: the ";" in their names must not reach the shell bare.)
RUN for attempt in 1 2 3; do \
      "${ANDROID_HOME}/cmdline-tools/latest/bin/sdkmanager" --install \
        "platforms;android-36" "build-tools;36.0.0" "ndk;28.2.13676358" >/dev/null \
        && break; \
      echo "sdkmanager failed (attempt ${attempt}), retrying"; sleep 15; \
      [ "${attempt}" = 3 ] && exit 1; \
    done
# Warm up with Flutter's own app template: this installs anything else the template asks for, the
# Gradle distribution, Flutter's Android engine jars and the Android Gradle plugin's dependencies
# (into the read-only cache). Nothing has to be installed into the SDK at run time. Large
# downloads (the engine jars are 100-200 MB each) are retried by Gradle and by the loop.
RUN export GRADLE_USER_HOME=/opt/gradle-cache PUB_CACHE=/opt/flutter/.pub-cache \
      GRADLE_OPTS="-Dorg.gradle.internal.http.connectionTimeout=120000 -Dorg.gradle.internal.http.socketTimeout=300000 -Dorg.gradle.internal.repository.max.retries=8 -Dorg.gradle.internal.repository.initial.backoff=2000" \
 && flutter config --android-sdk "${ANDROID_HOME}" >/dev/null \
 && flutter create --platforms=android --project-name warm /tmp/warm >/dev/null \
 && cd /tmp/warm \
 && for attempt in 1 2 3; do \
      flutter build apk --debug && break; \
      echo "warm-up build failed (attempt ${attempt}), retrying"; sleep 30; \
      [ "${attempt}" = 3 ] && exit 1; \
    done \
 && cd / && rm -rf /tmp/warm /home/sandbox/.config /home/sandbox/.dart-tool /home/sandbox/.flutter \
      /home/sandbox/.android /opt/gradle-cache/daemon /opt/gradle-cache/native \
      /opt/gradle-cache/caches/*/fileHashes /opt/gradle-cache/caches/journal-1 \
 && find /opt/gradle-cache -name '*.lock' -delete
# Flutter's Gradle plugin is an included build inside the SDK, and Gradle writes its .gradle and
# build folders next to it, which the read-only SDK cannot take. Keep the warmed plugin (with its
# compiled output) aside, and point the SDK's folder at a per-run copy in the workspace, which the
# build helper makes. Only files the sandbox user cannot read get their mode changed (changing
# every file would copy the whole SDK into a new layer).
# The same for the SDK's one Flutter plugin with Android code, integration_test (MD-6): Gradle
# configures its android/ folder as a project and refuses one it cannot write to. `flutter pub get`
# already checks that folder, so a `flutter` wrapper makes the copy whenever Flutter runs.
# (The build helper is copied after the warm-up, so changing it doesn't redo the warm-up.)
COPY flutter-build-apk.sh /usr/local/bin/aiem-flutter-build-apk
COPY flutter-wrapper.sh /usr/local/bin/aiem-flutter-wrapper
RUN chmod 0755 /usr/local/bin/aiem-flutter-build-apk /usr/local/bin/aiem-flutter-wrapper \
 && rm /usr/local/bin/flutter \
 && mv /usr/local/bin/aiem-flutter-wrapper /usr/local/bin/flutter \
 && mv /opt/flutter/packages/flutter_tools/gradle /opt/flutter-gradle-plugin \
 && find /opt/flutter-gradle-plugin -name '*.lock' -delete \
 && ln -s /workspace/.aiem-flutter/gradle /opt/flutter/packages/flutter_tools/gradle \
 && mv /opt/flutter/packages/integration_test/android /opt/flutter-integration-test-android \
 && ln -s /workspace/.aiem-flutter/integration_test_android /opt/flutter/packages/integration_test/android \
 && find "${ANDROID_HOME}" /opt/gradle-cache /opt/flutter /opt/flutter-gradle-plugin \
      /opt/flutter-integration-test-android \
      \( -type d ! -perm -0055 -o -type f ! -perm -0044 -o -type f -perm -0100 ! -perm -0001 \) \
      -exec chmod a+rX {} +
# /usr/local/bin first, as the sandbox runner sets it: `flutter` is then the wrapper above, not the
# SDK's own script (the dart image puts /opt/flutter/bin first).
ENV PATH=/usr/local/bin:${PATH}
WORKDIR /workspace
USER 10001:10001
# Build-time check as the sandbox user, the way runs build (see the script). The app depends on
# integration_test, as apps with QA's integration tests do (MD-4), so its plugin is built too.
RUN cd /tmp && flutter create --platforms=android --project-name check check >/dev/null \
 && cd check \
 && sed -i 's/^dev_dependencies:$/dev_dependencies:\n  integration_test:\n    sdk: flutter/' pubspec.yaml \
 && grep -q '^  integration_test:' pubspec.yaml \
 && AIEM_BUILD_DIAGNOSE=1 aiem-flutter-build-apk \
 && cd / && rm -rf /tmp/check /workspace/.gradle /workspace/.tmp /workspace/.aiem-flutter \
      /home/sandbox/.config /home/sandbox/.dart-tool /home/sandbox/.flutter /home/sandbox/.android \
      /home/sandbox/.pub-cache
