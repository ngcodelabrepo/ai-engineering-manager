import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;

import '../api/api_client.dart';
import '../api/models.dart';
import '../auth/auth_service.dart';
import '../config.dart';
import '../router.dart';
import '../screens/home_screen.dart';
import 'url_opener.dart';

/// Replaced in tests (ProviderScope overrides).
final configProvider = Provider<AppConfig>((ref) => AppConfig.fromEnvironment());

final authServiceProvider = Provider<AuthService>(
  (ref) => Auth0AuthService(ref.watch(configProvider)),
);

final httpClientProvider = Provider<http.Client>((ref) {
  final client = http.Client();
  ref.onDispose(client.close);
  return client;
});

final apiClientProvider = Provider<ApiClient>(
  (ref) => ApiClient(
    baseUrl: ref.watch(configProvider).apiUrl,
    token: () => ref.read(authServiceProvider).accessToken(),
    client: ref.watch(httpClientProvider),
  ),
);

/// Signed in or not. Starts by restoring a stored session.
class SessionController extends AsyncNotifier<bool> {
  @override
  Future<bool> build() => ref.read(authServiceProvider).restore();

  Future<void> signIn() async {
    state = const AsyncLoading();
    state = await AsyncValue.guard(() async {
      await ref.read(authServiceProvider).signIn();
      return true;
    });
  }

  Future<void> signOut() async {
    try {
      await ref.read(authServiceProvider).signOut();
    } finally {
      // Nothing of the previous user stays in memory.
      ref.invalidate(meProvider);
      ref.invalidate(projectsProvider);
      ref.invalidate(approvalsProvider);
      ref.invalidate(inboxProvider);
      ref.invalidate(readinessProvider);
      ref.invalidate(traceProvider);
      ref.invalidate(buildsProvider);
      ref.invalidate(routerProvider);
      ref.invalidate(homeTabProvider);
      state = const AsyncData(false);
    }
  }
}

final sessionProvider = AsyncNotifierProvider<SessionController, bool>(SessionController.new);

final meProvider = FutureProvider<Me>((ref) => ref.watch(apiClientProvider).me());

final projectsProvider = FutureProvider.family<List<Project>, String>(
  (ref, orgId) => ref.watch(apiClientProvider).projects(orgId),
);

/// Roles that can approve merges (the server checks too).
const approverRoles = {'owner', 'approver'};

/// Every merge waiting for a decision, in every organisation where the person can approve.
final approvalsProvider = FutureProvider<List<MergeRequest>>((ref) async {
  final me = await ref.watch(meProvider.future);
  final api = ref.watch(apiClientProvider);
  final lists = await Future.wait([
    for (final org in me.organizations.where((o) => approverRoles.contains(o.role)))
      api.pendingMerges(org.id, orgName: org.name),
  ]);
  return [for (final l in lists) ...l]..sort((a, b) => b.createdAt.compareTo(a.createdAt));
});

final inboxProvider = FutureProvider<Inbox>((ref) => ref.watch(apiClientProvider).inbox());

/// Gates of a run, by (org id, run id).
final readinessProvider = FutureProvider.family<Readiness, (String, String)>(
  (ref, key) => ref.watch(apiClientProvider).readiness(key.$1, key.$2),
);

/// Ticket trace, by (org id, ticket id).
final traceProvider = FutureProvider.family<TicketTrace, (String, String)>(
  (ref, key) => ref.watch(apiClientProvider).trace(key.$1, key.$2),
);

/// MD-5: a run's builds, by (org id, run id).
final buildsProvider = FutureProvider.family<RunBuilds, (String, String)>(
  (ref, key) => ref.watch(apiClientProvider).builds(key.$1, key.$2),
);

/// Opens links in the phone's browser. Replaced in tests.
final urlOpenerProvider = Provider<UrlOpener>((ref) => const LauncherUrlOpener());

/// APKs install only on Android. Replaced in tests.
final isAndroidProvider = Provider<bool>((ref) => defaultTargetPlatform == TargetPlatform.android);
