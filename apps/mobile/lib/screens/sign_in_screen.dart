import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../state/providers.dart';

class SignInScreen extends ConsumerWidget {
  const SignInScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = ref.watch(sessionProvider);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text('AI Engineering Manager', style: Theme.of(context).textTheme.headlineSmall),
                const SizedBox(height: 8),
                const Text(
                  'Approvals, alerts and progress for your organisations.',
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 32),
                if (session.isLoading)
                  const CircularProgressIndicator()
                else
                  FilledButton(
                    key: const Key('sign-in'),
                    onPressed: () => ref.read(sessionProvider.notifier).signIn(),
                    child: const Text('Sign in'),
                  ),
                if (session.hasError) ...[
                  const SizedBox(height: 16),
                  Text(
                    'Sign-in did not complete: ${session.error}',
                    key: const Key('sign-in-error'),
                    textAlign: TextAlign.center,
                    style: TextStyle(color: Theme.of(context).colorScheme.error),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
