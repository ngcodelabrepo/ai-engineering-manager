import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'router.dart';
import 'screens/sign_in_screen.dart';
import 'state/providers.dart';

void main() {
  runApp(const ProviderScope(child: AiemApp()));
}

/// Companion app: sign in, then organisations and their projects (MB-5). Approvals and
/// alerts follow in MB-6.
class AiemApp extends ConsumerWidget {
  const AiemApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = ThemeData(colorSchemeSeed: Colors.indigo, useMaterial3: true);
    final session = ref.watch(sessionProvider);
    if (session.value ?? false) {
      return MaterialApp.router(
        title: 'AI Engineering Manager',
        theme: theme,
        routerConfig: ref.watch(routerProvider),
      );
    }
    return MaterialApp(
      title: 'AI Engineering Manager',
      theme: theme,
      home: session.isLoading && !session.hasValue
          ? const Scaffold(body: Center(child: CircularProgressIndicator()))
          : const SignInScreen(),
    );
  }
}
