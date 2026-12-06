import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'screens/approval_screen.dart';
import 'screens/home_screen.dart';
import 'screens/projects_screen.dart';
import 'screens/ticket_screen.dart';

/// Screens for a signed-in user (the app shows the sign-in screen otherwise).
final routerProvider = Provider<GoRouter>((ref) {
  final router = GoRouter(
    routes: [
      GoRoute(
        path: '/',
        builder: (context, state) => const HomeScreen(),
        routes: [
          GoRoute(
            path: 'orgs/:orgId',
            builder: (context, state) => ProjectsScreen(orgId: state.pathParameters['orgId']!),
            routes: [
              GoRoute(
                path: 'tickets/:ticketId',
                builder: (context, state) => TicketScreen(
                  orgId: state.pathParameters['orgId']!,
                  ticketId: state.pathParameters['ticketId']!,
                ),
              ),
            ],
          ),
          GoRoute(
            path: 'approvals/:orgId/:requestId',
            builder: (context, state) => ApprovalScreen(
              orgId: state.pathParameters['orgId']!,
              requestId: state.pathParameters['requestId']!,
            ),
          ),
        ],
      ),
    ],
  );
  ref.onDispose(router.dispose);
  return router;
});
