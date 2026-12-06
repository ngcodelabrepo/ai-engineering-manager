import 'dart:io' show Platform;

/// Build-time settings, passed with --dart-define (see apps/mobile/README.md).
/// None of these are secrets: a native app's Auth0 client ID is public by design.
class AppConfig {
  const AppConfig({
    required this.apiUrl,
    required this.auth0Domain,
    required this.auth0ClientId,
    required this.auth0Audience,
  });

  /// Reads --dart-define values, with local-development defaults.
  factory AppConfig.fromEnvironment() {
    const api = String.fromEnvironment('API_URL');
    return AppConfig(
      apiUrl: api.isNotEmpty ? api : _localApi(),
      auth0Domain: const String.fromEnvironment(
        'AUTH0_DOMAIN',
        defaultValue: 'dev-jg3qw3lceynz55c5.us.auth0.com',
      ),
      auth0ClientId: const String.fromEnvironment('AUTH0_CLIENT_ID'),
      auth0Audience: const String.fromEnvironment(
        'AUTH0_AUDIENCE',
        defaultValue: 'https://api.aiem.ngcodelab.com',
      ),
    );
  }

  /// The API on the developer's machine: the Android emulator reaches it at 10.0.2.2.
  static String _localApi() =>
      Platform.isAndroid ? 'http://10.0.2.2:3001/api/v1' : 'http://localhost:3001/api/v1';

  final String apiUrl;
  final String auth0Domain;
  final String auth0ClientId;
  final String auth0Audience;

  bool get signInConfigured => auth0ClientId.isNotEmpty && auth0Domain.isNotEmpty;
}
