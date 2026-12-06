import 'dart:convert';

import 'package:aiem_mobile/api/api_client.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'support/fakes.dart';

void main() {
  ApiClient clientFor(http.Client c) => ApiClient(
        baseUrl: 'http://api.test/api/v1/',
        token: () async => 'abc',
        client: c,
      );

  test('sends the access token and reads organisations and projects', () async {
    final api = FakeApi();
    final client = clientFor(api.client);
    final me = await client.me();
    expect(me.email, 'owner@example.com');
    expect(me.organizations.map((o) => o.name), ['Acme', 'Beta']);
    expect(me.organizations.first.role, 'owner');
    final projects = await client.projects('o1');
    expect(projects.map((p) => '${p.name}:${p.status}'), ['Shop:active', 'Blog:draft']);
    expect(api.requests.map((r) => r.headers['authorization']), everyElement('Bearer abc'));
    expect(api.requests.first.url.toString(), 'http://api.test/api/v1/me');
  });

  test('turns API errors into ApiException with the code and message', () async {
    final api = FakeApi()..failWith = 403;
    await expectLater(
      clientFor(api.client).me(),
      throwsA(
        isA<ApiException>()
            .having((e) => e.status, 'status', 403)
            .having((e) => e.code, 'code', 'nope')
            .having((e) => e.message, 'message', 'Refused by the test.')
            .having((e) => e.unauthorized, 'unauthorized', false),
      ),
    );
    api.failWith = 401;
    await expectLater(
      clientFor(api.client).me(),
      throwsA(isA<ApiException>().having((e) => e.unauthorized, 'unauthorized', true)),
    );
  });

  test('explains an unreachable API', () async {
    final down = MockClient((_) async => throw http.ClientException('connection refused'));
    await expectLater(
      clientFor(down).me(),
      throwsA(
        isA<ApiException>()
            .having((e) => e.status, 'status', 0)
            .having((e) => e.message, 'message', contains('Cannot reach the platform API')),
      ),
    );
  });

  test('copes with an error body that is not JSON object', () async {
    final weird = MockClient((_) async => http.Response(jsonEncode(['x']), 500));
    await expectLater(
      clientFor(weird).me(),
      throwsA(isA<ApiException>().having((e) => e.message, 'message', 'The API answered 500.')),
    );
  });
}
