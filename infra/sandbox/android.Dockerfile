# Android build sandbox image (MD-1, docs/builds.md). Build: pnpm sandbox:images:android
# The Flutter image plus a JDK and the Android SDK, so `flutter build apk` runs in the sandbox.
# linux/amd64 only: the Android SDK's host tools (aapt2, ...) exist for x86-64 Linux only. On an
# Apple-silicon Mac Docker Desktop runs it through emulation (slower, same result).
ARG BASE_IMAGE=aiem/sandbox-dart:1
FROM ${BASE_IMAGE}
# Pinned: Android command-line tools (checked against its published SHA-256).
ARG CMDLINE_TOOLS_VERSION=11076708
ARG CMDLINE_TOOLS_SHA256=2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258
USER root
ENV ANDROID_HOME=/opt/android-sdk \
    ANDROID_SDK_ROOT=/opt/android-sdk \
    JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 \
    # Dependencies downloaded while warming up; read-only at run time (Gradle's read-only cache).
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
COPY flutter-build-apk.sh /usr/local/bin/aiem-flutter-build-apk
# Warm up with Flutter's own app template: this installs exactly the platforms, build-tools and
# NDK the template asks for, the Gradle distribution, and the Android Gradle plugin's
# dependencies (into the read-only cache). Nothing has to be installed into the SDK at run time.
RUN chmod 0755 /usr/local/bin/aiem-flutter-build-apk \
 && export GRADLE_USER_HOME=/opt/gradle-cache PUB_CACHE=/opt/flutter/.pub-cache \
 && flutter config --android-sdk "${ANDROID_HOME}" >/dev/null \
 && flutter create --platforms=android --project-name warm /tmp/warm >/dev/null \
 && cd /tmp/warm && flutter build apk --debug \
 && cd / && rm -rf /tmp/warm /home/sandbox/.config /home/sandbox/.dart-tool /home/sandbox/.flutter \
      /home/sandbox/.android /opt/gradle-cache/daemon /opt/gradle-cache/native \
      /opt/gradle-cache/caches/*/fileHashes /opt/gradle-cache/caches/journal-1 \
 && find /opt/gradle-cache -name '*.lock' -delete \
 # Flutter's Gradle plugin is an included build inside the SDK, and Gradle writes its .gradle and
 # build folders next to it, which the read-only SDK cannot take. Keep the warmed plugin (with its
 # compiled output) aside, and point the SDK's folder at a per-run copy in the workspace, which the
 # build helper makes.
 && mv /opt/flutter/packages/flutter_tools/gradle /opt/flutter-gradle-plugin \
 && find /opt/flutter-gradle-plugin -name '*.lock' -delete \
 && ln -s /workspace/.flutter-gradle-plugin /opt/flutter/packages/flutter_tools/gradle \
 && chmod -R a+rX "${ANDROID_HOME}" /opt/gradle-cache /opt/flutter /opt/flutter-gradle-plugin
WORKDIR /workspace
USER 10001:10001
# Build-time check as the sandbox user, the way runs build (see the script).
RUN cd /tmp && flutter create --platforms=android --project-name check check >/dev/null \
 && cd check && AIEM_BUILD_DIAGNOSE=1 aiem-flutter-build-apk \
 && cd / && rm -rf /tmp/check /workspace/.gradle /workspace/.tmp /workspace/.flutter-gradle-plugin \
      /home/sandbox/.config /home/sandbox/.dart-tool /home/sandbox/.flutter /home/sandbox/.android \
      /home/sandbox/.pub-cache
