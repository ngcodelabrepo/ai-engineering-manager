import 'dart:convert';

import 'package:http/http.dart' as http;

import 'models.dart';

/// A failed API call, with the API's error code when it sent one.
class ApiException implements Exception {
  const ApiException(this.status, this.code, this.message);

  final int status;
  final String? code;
  final String message;

  bool get unauthorized => status == 401;

  /// The server wants a token that shows multi-factor authentication (step-up).
  bool get mfaRequired => status == 403 && code == 'mfa_required';

  @override
  String toString() => message;
}

/// The platform API, authenticated with the signed-in user's access token.
class ApiClient {
  ApiClient({required this.baseUrl, required this.token, required http.Client client})
      : _client = client;

  final String baseUrl;
  final Future<String> Function() token;
  final http.Client _client;

  Future<Me> me() async => Me.fromJson(await _get('/me') as Map<String, dynamic>);

  Future<List<Project>> projects(String orgId) async {
    final list = await _get('/orgs/${Uri.encodeComponent(orgId)}/projects') as List<dynamic>;
    return [for (final p in list) Project.fromJson(p as Map<String, dynamic>)];
  }

  /// Pending approvals in one organisation.
  Future<List<MergeRequest>> pendingMerges(String orgId, {String orgName = ''}) async {
    final list = await _get('/orgs/${_e(orgId)}/merge-requests?status=pending') as List<dynamic>;
    return [
      for (final m in list) MergeRequest.fromJson(m as Map<String, dynamic>, orgName: orgName),
    ];
  }

  Future<Readiness> readiness(String orgId, String runId) async => Readiness.fromJson(
        await _get('/orgs/${_e(orgId)}/ticket-runs/${_e(runId)}/merge-readiness')
            as Map<String, dynamic>,
      );

  Future<TicketTrace> trace(String orgId, String ticketId) async => TicketTrace.fromJson(
        await _get('/orgs/${_e(orgId)}/tickets/${_e(ticketId)}/trace') as Map<String, dynamic>,
      );

  /// Approve and merge exactly the commit the request was opened for (needs MFA).
  Future<MergeDecision> approve(String orgId, String requestId, String note) => _decide(
        orgId,
        requestId,
        'approve',
        note,
      );

  /// Reject (a note is required; the ticket becomes blocked). Needs MFA.
  Future<MergeDecision> reject(String orgId, String requestId, String note) => _decide(
        orgId,
        requestId,
        'reject',
        note,
      );

  Future<MergeDecision> _decide(String orgId, String id, String how, String note) async =>
      MergeDecision.fromJson(
        await _send('POST', '/orgs/${_e(orgId)}/merge-requests/${_e(id)}/$how', {'note': note})
            as Map<String, dynamic>,
      );

  /// MD-5: a run's APKs and its CI artifacts. CI is best effort: a problem there is reported, not thrown.
  Future<RunBuilds> builds(String orgId, String runId) async {
    final builds = await _get('/orgs/$orgId/ticket-runs/$runId/builds') as List<dynamic>;
    List<CiArtifact> ci = const [];
    String? problem;
    try {
      final r = await _get('/orgs/$orgId/ticket-runs/$runId/ci-artifacts') as Map<String, dynamic>;
      ci = [for (final a in r['artifacts'] as List<dynamic>? ?? const []) CiArtifact.fromJson(a as Map<String, dynamic>)];
      if (r['available'] == false) problem = r['reason'] as String?;
    } on ApiException catch (e) {
      problem = e.message;
    }
    return RunBuilds(
      builds: [for (final b in builds) Build.fromJson(b as Map<String, dynamic>)],
      ci: ci,
      ciProblem: problem,
    );
  }

  /// MD-5: a fresh download link for a build (15 minutes; the server checks access).
  Future<String> buildDownloadUrl(String orgId, String buildId) async =>
      ((await _get('/orgs/$orgId/builds/$buildId/download')) as Map<String, dynamic>)['url'] as String;

  Future<Inbox> inbox() async => Inbox.fromJson(await _get('/me/notifications') as Map<String, dynamic>);

  Future<void> markRead(String id) async {
    await _send('POST', '/me/notifications/${_e(id)}/read', const <String, dynamic>{});
  }

  Future<void> markAllRead() async {
    await _send('POST', '/me/notifications/read-all', const <String, dynamic>{});
  }

  static String _e(String s) => Uri.encodeComponent(s);

  Future<Object?> _get(String path) => _send('GET', path, null);

  Future<Object?> _send(String method, String path, Map<String, dynamic>? payload) async {
    final bearer = await token();
    final http.Response res;
    try {
      final request = http.Request(method, Uri.parse('${baseUrl.replaceAll(RegExp(r'/$'), '')}$path'))
        ..headers.addAll({'authorization': 'Bearer $bearer', 'accept': 'application/json'});
      if (payload != null) {
        request.headers['content-type'] = 'application/json';
        request.body = jsonEncode(payload);
      }
      res = await http.Response.fromStream(await _client.send(request));
    } on Exception {
      throw ApiException(0, 'unreachable', 'Cannot reach the platform API ($baseUrl).');
    }
    final decoded = res.body.isEmpty ? null : jsonDecode(res.body);
    if (res.statusCode >= 200 && res.statusCode < 300) return decoded;
    final map = decoded is Map<String, dynamic> ? decoded : const <String, dynamic>{};
    final message = map['message'];
    throw ApiException(
      res.statusCode,
      map['code'] as String?,
      message is String ? message : 'The API answered ${res.statusCode}.',
    );
  }
}
