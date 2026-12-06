import 'dart:convert';

import 'package:aiem_mobile/auth/auth_service.dart';
import 'package:aiem_mobile/config.dart';
import 'package:aiem_mobile/main.dart';
import 'package:aiem_mobile/state/providers.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

/// Stands in for Auth0: no browser, no device keystore.
class FakeAuth implements AuthService {
  FakeAuth({this.signedIn = false, this.failSignIn = false});

  bool signedIn;
  bool failSignIn;
  int signIns = 0;
  int signOuts = 0;
  String token = 'test-token';

  @override
  Future<bool> restore() async => signedIn;

  @override
  Future<void> signIn() async {
    signIns++;
    if (failSignIn) throw Exception('the login page was closed');
    signedIn = true;
  }

  @override
  Future<String> accessToken() async {
    if (!signedIn) throw StateError('signed out');
    return token;
  }

  @override
  Future<void> signOut() async {
    signOuts++;
    signedIn = false;
  }
}

const testConfig = AppConfig(
  apiUrl: 'http://api.test/api/v1',
  auth0Domain: 'tenant.test',
  auth0ClientId: 'client',
  auth0Audience: 'https://api.test',
);

/// The platform API, answered in memory; records what the app asked for.
class FakeApi {
  final requests = <http.Request>[];
  int? failWith;

  late final client = MockClient((req) async {
    requests.add(req);
    if (failWith != null) {
      return http.Response(
        jsonEncode({'code': 'nope', 'message': 'Refused by the test.'}),
        failWith!,
      );
    }
    switch (req.url.path) {
      case '/api/v1/me':
        return http.Response(
          jsonEncode({
            'user': {'id': 'u1', 'email': 'owner@example.com', 'name': 'Owner'},
            'organizations': [
              {'id': 'o1', 'name': 'Acme', 'slug': 'acme', 'role': 'owner'},
              {'id': 'o2', 'name': 'Beta', 'slug': 'beta', 'role': 'viewer'},
            ],
          }),
          200,
        );
      case '/api/v1/orgs/o1/projects':
        return http.Response(
          jsonEncode([
            {'id': 'p1', 'name': 'Shop', 'status': 'active', 'description': ''},
            {'id': 'p2', 'name': 'Blog', 'status': 'draft', 'description': ''},
          ]),
          200,
        );
      case '/api/v1/orgs/o2/projects':
        return http.Response('[]', 200);
      default:
        return http.Response(jsonEncode({'message': 'not found'}), 404);
    }
  });
}

/// The real app with sign-in and the network replaced.
Widget testApp({required FakeAuth auth, required FakeApi api}) => ProviderScope(
      overrides: [
        configProvider.overrideWithValue(testConfig),
        authServiceProvider.overrideWithValue(auth),
        httpClientProvider.overrideWithValue(api.client),
      ],
      child: const AiemApp(),
    );
