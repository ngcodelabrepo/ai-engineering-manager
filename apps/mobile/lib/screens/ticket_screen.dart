import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../state/providers.dart';
import 'builds_section.dart';
import 'common.dart';
import 'trace_section.dart';

/// A ticket's trace, opened from a notification (an escalation, for example).
class TicketScreen extends ConsumerWidget {
  const TicketScreen({super.key, required this.orgId, required this.ticketId});

  final String orgId;
  final String ticketId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final trace = ref.watch(traceProvider((orgId, ticketId)));
    return Scaffold(
      appBar: AppBar(title: Text(trace.value == null ? 'Ticket' : trace.value!.key)),
      body: trace.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) =>
            ErrorView(error: e, onRetry: () => ref.invalidate(traceProvider((orgId, ticketId)))),
        data: (t) => ListView(
          children: [
            ListTile(
              title: Text('${t.key}: ${t.title}', key: const Key('ticket-title')),
              subtitle: Text(t.status.replaceAll('_', ' ')),
            ),
            for (final run in t.runs.take(1))
              if (run.reviews.isNotEmpty)
                Section(
                  title: 'Latest review',
                  child: ReviewSection(
                    review: run.reviews.reduce((a, b) => a.round >= b.round ? a : b),
                  ),
                ),
            for (final run in t.runs.take(1))
              Section(title: 'Builds', child: BuildsSection(orgId: orgId, runId: run.id)),
            Section(title: 'Trace', child: TraceSection(trace: t)),
          ],
        ),
      ),
    );
  }
}
