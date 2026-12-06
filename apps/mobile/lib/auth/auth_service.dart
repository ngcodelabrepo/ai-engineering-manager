import 'dart:io' show Platform;

import 'package:auth0_flutter/auth0_flutter.dart';

import '../config.dart';

/// Signing in and the access token for the API. The app talks to this interface only, so
/// tests replace it with a fake.
abstract class AuthService {
  /// True when a session is stored on the device (it is renewed when needed).
  Future<bool> restore();

  /// Opens the Auth0 login page (PKCE) and stores the session securely.
  Future<void> signIn();

  /// Signs in again with multi-factor authentication, for actions that require it
  /// (approving or rejecting a merge). The new session replaces the stored one.
  Future<void> stepUp();

  /// A valid access token for the API, renewed with the stored refresh token when expired.
  Future<String> accessToken();

  /// Ends the Auth0 session and deletes the stored tokens.
  Future<void> signOut();
}

class SignInNotConfigured implements Exception {
  const SignInNotConfigured();
  @override
  String toString() =>
      'Sign-in is not configured: build with --dart-define=AUTH0_CLIENT_ID=<native app client ID>.';
}

/// Auth0 Universal Login through the system browser, with PKCE. Tokens never touch plain
/// storage: the SDK's credentials manager keeps them in the Keychain or the Android Keystore.
class Auth0AuthService implements AuthService {
  Auth0AuthService(this.config) : _auth0 = Auth0(config.auth0Domain, config.auth0ClientId);

  final AppConfig config;
  final Auth0 _auth0;

  /// Android needs the scheme from build.gradle.kts (auth0Scheme); iOS uses the bundle ID.
  static const androidScheme = 'aiem';

  WebAuthentication get _web =>
      _auth0.webAuthentication(scheme: Platform.isAndroid ? androidScheme : null);

  @override
  Future<bool> restore() async {
    if (!config.signInConfigured) return false;
    return _auth0.credentialsManager.hasValidCredentials();
  }

  @override
  Future<void> signIn() async {
    if (!config.signInConfigured) throw const SignInNotConfigured();
    await _web.login(
      audience: config.auth0Audience,
      scopes: const {'openid', 'profile', 'email', 'offline_access'},
    );
  }

  /// OpenID PAPE policy asking Auth0 for a multi-factor login (the same as the web; see
  /// docs/auth0.md for the Action that enforces it and puts "mfa" in the token's amr).
  static const mfaAcr = 'http://schemas.openid.net/pape/policies/2007/06/multi-factor';

  @override
  Future<void> stepUp() async {
    if (!config.signInConfigured) throw const SignInNotConfigured();
    await _web.login(
      audience: config.auth0Audience,
      scopes: const {'openid', 'profile', 'email', 'offline_access'},
      parameters: const {'acr_values': mfaAcr},
    );
  }

  @override
  Future<String> accessToken() async {
    final credentials = await _auth0.credentialsManager.credentials();
    return credentials.accessToken;
  }

  @override
  Future<void> signOut() async {
    try {
      await _web.logout();
    } finally {
      await _auth0.credentialsManager.clearCredentials();
    }
  }
}
