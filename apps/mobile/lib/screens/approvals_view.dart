import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../state/providers.dart';
import 'common.dart';

/// Merges waiting for this person's decision, across their organisations.
class ApprovalsView extends ConsumerWidget {
  const ApprovalsView({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final approvals = ref.watch(approvalsProvider);
    return approvals.when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (e, _) => ErrorView(
        error: e,
        onRetry: () {
          // The approvals depend on the person's organisations: refresh both.
          ref.invalidate(meProvider);
          ref.invalidate(approvalsProvider);
        },
      ),
      data: (list) => RefreshIndicator(
        onRefresh: () => ref.refresh(approvalsProvider.future),
        child: ListView(
          children: list.isEmpty
              ? const [
                  Padding(
                    padding: EdgeInsets.all(24),
                    child: Text('Nothing is waiting for your approval.', key: Key('no-approvals')),
                  ),
                ]
              : [
                  for (final m in list)
                    ListTile(
                      key: Key('approval-${m.id}'),
                      leading: const Icon(Icons.merge_type),
                      title: Text('${m.ticketKey}: ${m.ticketTitle}'),
                      subtitle: Text('${m.orgName} · PR #${m.prNumber} · ${m.shortSha}'),
                      trailing: const Icon(Icons.chevron_right),
                      onTap: () => context.push('/approvals/${m.orgId}/${m.id}'),
                    ),
                ],
        ),
      ),
    );
  }
}
