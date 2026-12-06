import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../state/providers.dart';
import 'approvals_view.dart';
import 'inbox_view.dart';
import 'organizations_screen.dart';

/// Which home tab is shown: 0 approvals, 1 inbox, 2 organisations.
class HomeTab extends Notifier<int> {
  @override
  int build() => 0;

  void select(int index) => state = index;
}

final homeTabProvider = NotifierProvider<HomeTab, int>(HomeTab.new);

class HomeScreen extends ConsumerWidget {
  const HomeScreen({super.key});

  static const _titles = ['Approvals', 'Inbox', 'Organisations'];

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tab = ref.watch(homeTabProvider);
    final waiting = ref.watch(approvalsProvider).value?.length ?? 0;
    final unread = ref.watch(inboxProvider).value?.unread ?? 0;
    return Scaffold(
      appBar: AppBar(
        title: Text(_titles[tab]),
        actions: [
          IconButton(
            key: const Key('sign-out'),
            tooltip: 'Sign out',
            icon: const Icon(Icons.logout),
            onPressed: () => ref.read(sessionProvider.notifier).signOut(),
          ),
        ],
      ),
      body: IndexedStack(
        index: tab,
        children: const [ApprovalsView(), InboxView(), OrganizationsView()],
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: tab,
        onDestinationSelected: (i) => ref.read(homeTabProvider.notifier).select(i),
        destinations: [
          NavigationDestination(
            key: const Key('tab-approvals'),
            icon: Badge(
              label: Text('$waiting'),
              isLabelVisible: waiting > 0,
              child: const Icon(Icons.fact_check_outlined),
            ),
            label: 'Approvals',
          ),
          NavigationDestination(
            key: const Key('tab-inbox'),
            icon: Badge(
              label: Text('$unread'),
              isLabelVisible: unread > 0,
              child: const Icon(Icons.inbox_outlined),
            ),
            label: 'Inbox',
          ),
          const NavigationDestination(
            key: Key('tab-orgs'),
            icon: Icon(Icons.business_outlined),
            label: 'Organisations',
          ),
        ],
      ),
    );
  }
}
