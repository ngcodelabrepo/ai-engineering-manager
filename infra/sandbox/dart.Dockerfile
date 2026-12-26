# Dart / Flutter sandbox image (MC-2, docs/languages.md). Build: pnpm sandbox:images:dart
# Flutter stable, on the shared base: same unprivileged user, read-only root, no capabilities.
ARG BASE_IMAGE=aiem/sandbox-base:1
FROM ${BASE_IMAGE}
# Pinned stable release (the tag the stable branch pointed at when chosen).
ARG FLUTTER_VERSION=3.50.4
USER root
ENV FLUTTER_ROOT=/opt/flutter \
    FLUTTER_SUPPRESS_ANALYTICS=true \
    DART_SUPPRESS_ANALYTICS=true \
    PUB_ENVIRONMENT=aiem-sandbox
# The SDK's own packages (flutter_tools' dependencies) stay inside the SDK, read-only at run time.
ENV PATH=/opt/flutter/bin:${PATH} \
    PUB_CACHE=/opt/flutter/.pub-cache
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl unzip xz-utils \
 && rm -rf /var/lib/apt/lists/* \
 && git clone --quiet --depth 1 --branch "${FLUTTER_VERSION}" \
      https://github.com/flutter/flutter.git "${FLUTTER_ROOT}" \
 # The SDK belongs to root; the sandbox user runs it read-only.
 && git config --system --add safe.directory "${FLUTTER_ROOT}" \
 # Warm everything `flutter test` needs (tester, patched SDK, tool snapshot, the tool's own
 # packages) at build time, so nothing under the SDK is written or downloaded while a run works.
 && flutter create --template=package /tmp/warm >/dev/null \
 && cd /tmp/warm && flutter test \
 # (HOME is /home/sandbox from the base, so the tool's settings landed there; a run's home is
 # a fresh tmpfs anyway.)
 && cd / && rm -rf /tmp/warm /home/sandbox/.config /home/sandbox/.dart-tool /home/sandbox/.flutter \
 # iOS USB tools only download on macOS, so on Linux their folders never exist and the tool
 # "updates" them (rewriting stamps) on every call. Give them their empty folders.
 && for a in libimobiledevice libusbmuxd libplist openssl libimobiledeviceglue ios-deploy; do \
      mkdir -p "${FLUTTER_ROOT}/bin/cache/artifacts/$a"; done \
 && touch "${FLUTTER_ROOT}/bin/cache/artifacts/libimobiledevice/idevicesyslog" \
          "${FLUTTER_ROOT}/bin/cache/artifacts/libusbmuxd/iproxy" \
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
 # Some files the warm-up wrote are private to root; the sandbox user only needs to read them.
 && chmod -R a+rX "${FLUTTER_ROOT}"
# A run's packages download into its own home (tmpfs) through the egress proxy.
ENV PUB_CACHE=/home/sandbox/.pub-cache \
    FLUTTER_ALREADY_LOCKED=true
WORKDIR /workspace
USER 10001:10001
# Build-time check: the sandbox user can't write the root-owned SDK, so if `flutter test` still
# wants to write or download anything inside it, the image fails to build here.
RUN cd /tmp && flutter create --template=package check >/dev/null \
 && cd check && flutter test \
 && cd / && rm -rf /tmp/check /home/sandbox/.pub-cache /home/sandbox/.config /home/sandbox/.dart-tool \
      /home/sandbox/.flutter /tmp/flutter.lockfile /tmp/flutter_version_check.stamp
