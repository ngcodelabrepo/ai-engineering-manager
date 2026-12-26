import 'dart:convert';

import 'package:aiem_mobile/auth/auth_service.dart';
import 'package:aiem_mobile/config.dart';
import 'package:aiem_mobile/main.dart';
import 'package:aiem_mobile/state/providers.dart';
import 'package:aiem_mobile/state/url_opener.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

/// Stands in for Auth0: no browser, no device keystore.
class FakeAuth implements AuthService {
  FakeAuth({this.signedIn = false, this.failSignIn = false});

  bool signedIn;
  bool failSignIn;
  bool failStepUp = false;
  int signIns = 0;
  int signOuts = 0;
  int stepUps = 0;
  String token = 'test-token';

  @override
  Future<bool> restore() async => signedIn;

  @override
  Future<void> signIn() async {
    signIns++;
    if (failSignIn) throw Exception('the login page was closed');
    signedIn = true;
  }

  /// A multi-factor sign-in: the new token is what the fake API accepts for decisions.
  @override
  Future<void> stepUp() async {
    stepUps++;
    if (failStepUp) throw Exception('the second factor was not given');
    token = 'mfa-token';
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

  /// Pending merge requests in org o1 (the person is its owner).
  final pending = <String>{'mr1'};
  final readIds = <String>{};
  final decisions = <String, Map<String, dynamic>>{};

  /// MD-5: run r1's APK; set [buildExpired] to see an expired one.
  bool buildExpired = false;

  static http.Response json(Object body, [int status = 200]) =>
      http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});

  Map<String, dynamic> _notification(String id, String kind, String title, String link) => {
        'id': id,
        'orgId': 'o1',
        'orgName': 'Acme',
        'kind': kind,
        'title': title,
        'body': 'Body of $id.',
        'link': link,
        'readAt': readIds.contains(id) ? '2026-12-06T10:00:00Z' : null,
        'createdAt': '2026-12-06T09:00:00Z',
      };

  late final client = MockClient((req) async {
    requests.add(req);
    if (failWith != null) {
      return http.Response(
        jsonEncode({'code': 'nope', 'message': 'Refused by the test.'}),
        failWith!,
      );
    }
    final path = req.url.path;
    if (req.method == 'POST') return _post(req, path);
    if (path == '/api/v1/orgs/o1/merge-requests') {
      return json([
        if (pending.contains('mr1'))
          {
            'id': 'mr1',
            'orgId': 'o1',
            'ticketId': 't1',
            'ticketRunId': 'r1',
            'prNumber': 7,
            'headSha': 'abcdef1234567',
            'status': 'pending',
            'error': null,
            'createdAt': '2026-12-06T09:00:00Z',
            'ticket': {'key': 'T-1', 'title': 'Remove items', 'planId': 'pl1'},
            'run': {'branch': 'ai/t-1/change', 'prUrl': 'https://github.test/pull/7', 'attempt': 1},
          },
      ]);
    }
    if (path == '/api/v1/orgs/o1/ticket-runs/r1/merge-readiness') {
      return json({
        'ready': true,
        'blockers': <String>[],
        'gates': [
          {'key': 'tests', 'label': 'Tests', 'status': 'passed', 'critical': true, 'summary': 'exit 0'},
          {'key': 'qa', 'label': 'QA tests (acceptance criteria)', 'status': 'passed', 'critical': true, 'summary': '1 test file(s) added'},
          {'key': 'code_review', 'label': 'Independent review', 'status': 'passed', 'critical': true, 'summary': 'approved'},
        ],
      });
    }
    if (path == '/api/v1/orgs/o1/ticket-runs/r1/builds') {
      return json([
        {
          'id': 'b1',
          'name': 'app-debug.apk',
          'sizeBytes': 73400320,
          'sha256': 'f00dcafe0123456789abcdef',
          'headSha': 'abcdef1234567',
          'expiresAt': buildExpired ? '2020-01-01T00:00:00Z' : '2099-01-09T00:00:00Z',
          'deletedAt': null,
        },
      ]);
    }
    if (path == '/api/v1/orgs/o1/ticket-runs/r1/ci-artifacts') {
      return json({
        'available': true,
        'reason': null,
        'artifacts': [
          {
            'name': 'ios-unsigned-abcdef1',
            'sizeBytes': 20971520,
            'expired': false,
            'expiresAt': '2099-01-09T00:00:00Z',
            'digest': 'sha256:0123456789abcdef0123',
            'runUrl': 'https://github.test/acme/app/actions/runs/1',
            'workflowName': 'Flutter CI (AI Engineering Manager)',
          },
        ],
      });
    }
    if (path == '/api/v1/orgs/o1/builds/b1/download') {
      return json({'url': 'https://storage.test/app-debug.apk?sig=short-lived', 'expiresInSeconds': 900});
    }
    if (path == '/api/v1/orgs/o1/tickets/t1/trace') {
      return json({
        'ticket': {
          'key': 'T-1',
          'title': 'Remove items',
          'status': 'review_pending',
          'acceptanceCriteria': ['remove(id) deletes the item', 'unknown ids return false'],
        },
        'costs': {'totalUsd': 0.42},
        'runs': [
          {
            'id': 'r1',
            'attempt': 1,
            'status': 'pr_opened',
            'branch': 'ai/t-1/change',
            'qa': {'status': 'passed'},
            'reviews': [
              {
                'round': 1,
                'status': 'completed',
                'outcome': 'approved_with_suggestions',
                'summary': 'Looks right; one naming nit.',
                'reviewerModel': 'anthropic/claude-opus-5-5',
                'comments': [
                  {'severity': 'minor', 'path': 'src/todo.js', 'line': 3, 'body': 'Name it better.'},
                ],
              },
            ],
          },
        ],
        'timeline': [
          {'at': '2026-12-06T08:00:00Z', 'action': 'ticket_run.requested', 'actor': 'Owner'},
          {'at': '2026-12-06T08:30:00Z', 'action': 'review.completed', 'actor': 'agent'},
          {'at': '2026-12-06T09:00:00Z', 'action': 'merge.requested', 'actor': 'platform'},
        ],
      });
    }
    if (path == '/api/v1/me/notifications') {
      final items = [
        _notification('n1', 'merge_approval', 'Approve merge: T-1: Remove items', '/orgs/o1/approvals'),
        _notification('n2', 'escalation', 'Escalated: T-1: Remove items', '/orgs/o1/tickets/t1'),
        _notification('n3', 'budget_threshold', 'Budget: 80% of US\$10.00 used', '/orgs/o1/costs'),
      ];
      return json({'unread': items.where((n) => n['readAt'] == null).length, 'items': items});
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

  http.Response _post(http.Request req, String path) {
    final decision = RegExp(r'^/api/v1/orgs/o1/merge-requests/(\w+)/(approve|reject)$').firstMatch(path);
    if (decision != null) {
      // The server's rule: deciding a merge needs a multi-factor token.
      if (req.headers['authorization'] != 'Bearer mfa-token') {
        return json({'code': 'mfa_required', 'permission': 'merge:approve'}, 403);
      }
      final body = jsonDecode(req.body) as Map<String, dynamic>;
      final how = decision.group(2)!;
      if (how == 'reject' && (body['note'] as String? ?? '').isEmpty) {
        return json({'code': 'note_required', 'message': 'A note is required to reject.'}, 400);
      }
      pending.remove(decision.group(1));
      decisions[decision.group(1)!] = {'how': how, 'note': body['note']};
      return json({'id': decision.group(1), 'status': how == 'approve' ? 'merged' : 'rejected', 'error': null});
    }
    final read = RegExp(r'^/api/v1/me/notifications/(\w+)/read$').firstMatch(path);
    if (read != null) {
      readIds.add(read.group(1)!);
      return json({'updated': 1});
    }
    if (path == '/api/v1/me/notifications/read-all') {
      readIds.addAll(['n1', 'n2', 'n3']);
      return json({'updated': 3});
    }
    return json({'message': 'not found'}, 404);
  }
}

/// Records the links the app would open in the browser.
class FakeOpener implements UrlOpener {
  final opened = <String>[];

  @override
  Future<bool> open(String url) async {
    opened.add(url);
    return true;
  }
}

/// The real app with sign-in, the network and the browser replaced.
Widget testApp({
  required FakeAuth auth,
  required FakeApi api,
  FakeOpener? opener,
  bool android = true,
}) =>
    ProviderScope(
      overrides: [
        configProvider.overrideWithValue(testConfig),
        authServiceProvider.overrideWithValue(auth),
        httpClientProvider.overrideWithValue(api.client),
        urlOpenerProvider.overrideWithValue(opener ?? FakeOpener()),
        isAndroidProvider.overrideWithValue(android),
      ],
      child: const AiemApp(),
    );
