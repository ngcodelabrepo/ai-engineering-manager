import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;

import '../api/api_client.dart';
import '../api/models.dart';
import '../auth/auth_service.dart';
import '../config.dart';
import '../router.dart';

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
      ref.invalidate(routerProvider);
      state = const AsyncData(false);
    }
  }
}

final sessionProvider = AsyncNotifierProvider<SessionController, bool>(SessionController.new);

final meProvider = FutureProvider<Me>((ref) => ref.watch(apiClientProvider).me());

final projectsProvider = FutureProvider.family<List<Project>, String>(
  (ref, orgId) => ref.watch(apiClientProvider).projects(orgId),
);
