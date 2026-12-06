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

  Future<Object?> _get(String path) async {
    final bearer = await token();
    final http.Response res;
    try {
      res = await _client.get(
        Uri.parse('${baseUrl.replaceAll(RegExp(r'/$'), '')}$path'),
        headers: {'authorization': 'Bearer $bearer', 'accept': 'application/json'},
      );
    } on Exception {
      throw ApiException(0, 'unreachable', 'Cannot reach the platform API ($baseUrl).');
    }
    final body = res.body.isEmpty ? null : jsonDecode(res.body);
    if (res.statusCode >= 200 && res.statusCode < 300) return body;
    final map = body is Map<String, dynamic> ? body : const <String, dynamic>{};
    final message = map['message'];
    throw ApiException(
      res.statusCode,
      map['code'] as String?,
      message is String ? message : 'The API answered ${res.statusCode}.',
    );
  }
}
