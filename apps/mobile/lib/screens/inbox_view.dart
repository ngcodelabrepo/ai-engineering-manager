import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../api/models.dart';
import '../state/providers.dart';
import 'common.dart';
import 'home_screen.dart';

/// The person's notifications (MB-1): approvals, escalations, regressions, failed runs, budget.
class InboxView extends ConsumerWidget {
  const InboxView({super.key});

  Future<void> _open(BuildContext context, WidgetRef ref, AppNotification n) async {
    final messenger = ScaffoldMessenger.of(context);
    if (!n.read) {
      await ref.read(apiClientProvider).markRead(n.id);
      ref.invalidate(inboxProvider);
    }
    final approvals = RegExp(r'^/orgs/[^/]+/approvals$').firstMatch(n.link);
    final ticket = RegExp(r'^/orgs/([^/]+)/tickets/([^/]+)$').firstMatch(n.link);
    if (approvals != null) {
      ref.invalidate(approvalsProvider);
      ref.read(homeTabProvider.notifier).select(0);
    } else if (ticket != null) {
      if (context.mounted) context.push('/orgs/${ticket.group(1)}/tickets/${ticket.group(2)}');
    } else {
      messenger.showSnackBar(const SnackBar(content: Text('Open this one on the web.')));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final inbox = ref.watch(inboxProvider);
    return inbox.when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (e, _) => ErrorView(error: e, onRetry: () => ref.invalidate(inboxProvider)),
      data: (box) => RefreshIndicator(
        onRefresh: () => ref.refresh(inboxProvider.future),
        child: ListView(
          children: [
            if (box.unread > 0)
              Align(
                alignment: Alignment.centerRight,
                child: TextButton(
                  key: const Key('read-all'),
                  onPressed: () async {
                    await ref.read(apiClientProvider).markAllRead();
                    ref.invalidate(inboxProvider);
                  },
                  child: Text('Mark all ${box.unread} read'),
                ),
              ),
            if (box.items.isEmpty)
              const Padding(
                padding: EdgeInsets.all(24),
                child: Text('No notifications yet.'),
              ),
            for (final n in box.items)
              ListTile(
                key: Key('notification-${n.id}'),
                leading: Icon(n.read ? Icons.mark_email_read_outlined : Icons.mark_email_unread),
                title: Text(
                  n.title,
                  style: n.read ? null : const TextStyle(fontWeight: FontWeight.bold),
                ),
                subtitle: Text('${n.body}\n${n.orgName}'),
                isThreeLine: true,
                onTap: () => _open(context, ref, n),
              ),
          ],
        ),
      ),
    );
  }
}
