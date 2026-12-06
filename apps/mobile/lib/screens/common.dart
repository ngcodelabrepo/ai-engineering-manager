import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api_client.dart';
import '../state/providers.dart';

/// An error from the API, with the way out: sign in again when the session ended.
class ErrorView extends ConsumerWidget {
  const ErrorView({super.key, required this.error, required this.onRetry});

  final Object error;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final expired = error is ApiException && (error as ApiException).unauthorized;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              expired ? 'Your session has ended.' : error.toString(),
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 16),
            FilledButton(
              onPressed: expired ? () => ref.read(sessionProvider.notifier).signOut() : onRetry,
              child: Text(expired ? 'Sign in again' : 'Try again'),
            ),
          ],
        ),
      ),
    );
  }
}
