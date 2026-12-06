import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'screens/organizations_screen.dart';
import 'screens/projects_screen.dart';

/// Screens for a signed-in user (the app shows the sign-in screen otherwise).
final routerProvider = Provider<GoRouter>((ref) {
  final router = GoRouter(
    routes: [
      GoRoute(
        path: '/',
        builder: (context, state) => const OrganizationsScreen(),
        routes: [
          GoRoute(
            path: 'orgs/:orgId',
            builder: (context, state) => ProjectsScreen(orgId: state.pathParameters['orgId']!),
          ),
        ],
      ),
    ],
  );
  ref.onDispose(router.dispose);
  return router;
});
