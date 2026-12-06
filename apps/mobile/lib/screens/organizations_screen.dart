import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../state/providers.dart';
import 'common.dart';

class OrganizationsScreen extends ConsumerWidget {
  const OrganizationsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final me = ref.watch(meProvider);
    return Scaffold(
      appBar: AppBar(
        title: const Text('Organisations'),
        actions: [
          IconButton(
            key: const Key('sign-out'),
            tooltip: 'Sign out',
            icon: const Icon(Icons.logout),
            onPressed: () => ref.read(sessionProvider.notifier).signOut(),
          ),
        ],
      ),
      body: me.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => ErrorView(error: e, onRetry: () => ref.invalidate(meProvider)),
        data: (me) => RefreshIndicator(
          onRefresh: () => ref.refresh(meProvider.future),
          child: me.organizations.isEmpty
              ? ListView(
                  children: const [
                    Padding(
                      padding: EdgeInsets.all(24),
                      child: Text('You are not in any organisation yet. Create one on the web.'),
                    ),
                  ],
                )
              : ListView(
                  children: [
                    for (final org in me.organizations)
                      ListTile(
                        key: Key('org-${org.id}'),
                        title: Text(org.name),
                        subtitle: Text(org.role),
                        trailing: const Icon(Icons.chevron_right),
                        onTap: () => context.go('/orgs/${org.id}'),
                      ),
                  ],
                ),
        ),
      ),
    );
  }
}
