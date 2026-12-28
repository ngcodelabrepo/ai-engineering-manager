#!/bin/sh
# MD-6: `flutter` in the Android image. The SDK's integration_test/android folder links to a
# per-run copy in the workspace (Gradle refuses a plugin project it cannot write to, and the SDK
# is read-only), so that copy must exist before Flutter looks at plugins: `flutter pub get` checks
# the plugin's Android code, long before any build. Make it on first use, then run Flutter.
dest=/workspace/.aiem-flutter/integration_test_android
if [ ! -d "$dest" ] && [ -w /workspace ]; then
  mkdir -p /workspace/.aiem-flutter
  cp -R /opt/flutter-integration-test-android "$dest"
fi
exec /opt/flutter/bin/flutter "$@"
