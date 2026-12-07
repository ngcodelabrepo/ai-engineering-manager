# Dart / Flutter sandbox image (MC-2, docs/languages.md). Build: pnpm sandbox:images:dart
# Flutter stable, on the shared base: same unprivileged user, read-only root, no capabilities.
ARG BASE_IMAGE=aiem/sandbox-base:1
FROM ${BASE_IMAGE}
# Pinned stable release (the tag the stable branch pointed at when chosen).
ARG FLUTTER_VERSION=3.50.2
USER root
ENV FLUTTER_ROOT=/opt/flutter \
    PATH=/opt/flutter/bin:/opt/flutter/bin/cache/dart-sdk/bin:${PATH} \
    FLUTTER_SUPPRESS_ANALYTICS=true \
    DART_SUPPRESS_ANALYTICS=true \
    PUB_ENVIRONMENT=aiem-sandbox
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl unzip xz-utils \
 && rm -rf /var/lib/apt/lists/* \
 && git clone --quiet --depth 1 --branch "${FLUTTER_VERSION}" \
      https://github.com/flutter/flutter.git "${FLUTTER_ROOT}" \
 # The SDK belongs to root; the sandbox user runs it read-only.
 && git config --system --add safe.directory "${FLUTTER_ROOT}" \
 # Warm everything `flutter test` needs (tester, patched SDK, tool snapshot) at build time, so
 # nothing under the read-only SDK has to be written or downloaded while a run works.
 && flutter create --template=package /tmp/warm >/dev/null \
 && cd /tmp/warm && flutter test \
 && cd / && rm -rf /tmp/warm /root/.pub-cache /root/.config /root/.dart-tool /root/.flutter \
 # Every flutter call rewrites bin/cache/engine.stamp and engine.realm. They were written above
 # and can't change in this image, so the script that rewrites them becomes a no-op.
 && printf '#!/usr/bin/env bash\n# AIEM sandbox: engine version fixed at image build (read-only SDK).\nexit 0\n' \
      > "${FLUTTER_ROOT}/bin/internal/update_engine_version.sh" \
 # The other files the tool writes inside the SDK at run time point at writable tmpfs.
 && ln -sf /tmp/flutter.lockfile "${FLUTTER_ROOT}/bin/cache/lockfile" \
 && ln -sf /tmp/flutter_version_check.stamp "${FLUTTER_ROOT}/bin/cache/flutter_version_check.stamp" \
 # The runner sets PATH itself (/usr/local/bin:/usr/bin:/bin), so the tools live there too.
 && ln -s "${FLUTTER_ROOT}/bin/flutter" /usr/local/bin/flutter \
 && ln -s "${FLUTTER_ROOT}/bin/dart" /usr/local/bin/dart \
 && flutter --version
# Packages download into the run's own home (tmpfs) through the egress proxy.
ENV PUB_CACHE=/home/sandbox/.pub-cache \
    FLUTTER_ALREADY_LOCKED=true
WORKDIR /workspace
USER 10001:10001
