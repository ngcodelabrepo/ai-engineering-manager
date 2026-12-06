# AIEM mobile

The companion app for AI Engineering Manager:

- **Approvals** (MB-6): every merge waiting for you, across the organisations where you are an owner or
  approver. Before you decide, each one shows its **quality gates**, the **independent review**
  (outcome, reviewer model, comments) and the **ticket trace** (acceptance criteria, runs, cost,
  latest events). You can **approve** (the note is optional) or **reject** (the note is required).
- **Multi-factor step-up**: the server requires MFA for decisions, exactly as on the web. When it
  answers `mfa_required`, the app explains why and signs you in again with Auth0 using the same
  `acr_values` the web uses, then retries the decision once. Cancelling decides nothing. Every rule
  stays on the server: the same request re-checks the gates, the exact commit, your role and branch
  protection.
- **Inbox** (MB-1 notifications), with an unread badge. Opening a notification marks it read:
  - an approval notification goes to Approvals;
  - an escalation opens the ticket's trace;
  - anything else says to open it on the web.
- **Organisations and projects** (MB-5).

- **Sign-in**: Auth0 Universal Login in the system browser, with PKCE. Tokens are kept by
  `auth0_flutter`'s credentials manager in the iOS Keychain or the Android Keystore, and are renewed
  with the refresh token. Signing out ends the Auth0 session and deletes them.
- **State and routing**: Riverpod and GoRouter. The API client uses `package:http`.
- **Platforms**: Android 8.0+ (API 26) and iOS 15+.

## One-time Auth0 setup

The web app uses a *Regular Web Application* in Auth0. Phones need their own **Native**
application:

1. In Auth0, go to **Applications → Create Application → Native**, and name it "AIEM Mobile".
2. Under **Allowed Callback URLs** and **Allowed Logout URLs**, add both:
   ```
   aiem://dev-jg3qw3lceynz55c5.us.auth0.com/android/com.ngcodelab.aiem_mobile/callback,
   com.ngcodelab.aiemMobile://dev-jg3qw3lceynz55c5.us.auth0.com/ios/com.ngcodelab.aiemMobile/callback
   ```
3. Under **APIs → AIEM API → Settings**, turn on **Allow Offline Access**, so the app gets a
   refresh token and you stay signed in.
4. Copy the Native application's **Client ID**. It is public by design (not a secret).

## Run

```bash
cd apps/mobile
flutter pub get
# API running locally (pnpm dev): the Android emulator reaches it at 10.0.2.2, iOS at localhost.
flutter run --dart-define=AUTH0_CLIENT_ID=<native client id>
# Another API:
flutter run --dart-define=AUTH0_CLIENT_ID=... --dart-define=API_URL=https://api.example.com/api/v1
```

| Define | Default |
| --- | --- |
| `AUTH0_CLIENT_ID` | none: required to sign in |
| `AUTH0_DOMAIN` | `dev-jg3qw3lceynz55c5.us.auth0.com` (see below for Android) |
| `AUTH0_AUDIENCE` | `https://api.aiem.ngcodelab.com` |
| `API_URL` | `http://10.0.2.2:3001/api/v1` (Android emulator) or `http://localhost:3001/api/v1` (iOS) |

If you change the Auth0 domain, also change it for the Android callback: run with
`flutter run -P auth0Domain=<domain>`, or edit the default in `android/app/build.gradle.kts`.
Plain `http` is allowed only in debug builds on Android, and only for local addresses on iOS.

## Tests

```bash
flutter analyze
flutter test                                  # unit and widget tests
flutter test integration_test -d <device>     # the whole app on a device or emulator
```

Tests swap Auth0 and the API for in-memory fakes (`test/support/fakes.dart`), so no account or
network is needed. CI runs:

- **analyze and the widget tests** on every pull request;
- **an Android debug build and the integration test on an Android 14 emulator** on every pull request;
- **an iOS simulator build** only when started by hand (Actions → "Mobile on iOS"), because macOS minutes cost more.
