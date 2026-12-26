import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../api/api_client.dart';
import '../api/models.dart';
import '../state/providers.dart';
import 'builds_section.dart';
import 'common.dart';
import 'trace_section.dart';

/// One merge waiting for a decision: everything needed to decide (gates, the independent review,
/// the ticket's trace), then approve or reject. The server re-checks everything and requires
/// multi-factor authentication, exactly as on the web.
class ApprovalScreen extends ConsumerStatefulWidget {
  const ApprovalScreen({super.key, required this.orgId, required this.requestId});

  final String orgId;
  final String requestId;

  @override
  ConsumerState<ApprovalScreen> createState() => _ApprovalScreenState();
}

class _ApprovalScreenState extends ConsumerState<ApprovalScreen> {
  final _note = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  Future<bool> _confirmMfa() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Confirm it is you'),
        content: const Text(
          'Approving or rejecting a merge needs multi-factor authentication. '
          'You will sign in again with your second factor.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(
            key: const Key('mfa-continue'),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Continue'),
          ),
        ],
      ),
    );
    return ok ?? false;
  }

  Future<void> _decide(MergeRequest m, {required bool approve}) async {
    final note = _note.text.trim();
    if (!approve && note.isEmpty) {
      setState(() => _error = 'Say why you reject it: the note goes to the ticket.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    final api = ref.read(apiClientProvider);
    Future<MergeDecision> call() =>
        approve ? api.approve(m.orgId, m.id, note) : api.reject(m.orgId, m.id, note);
    try {
      MergeDecision result;
      try {
        result = await call();
      } on ApiException catch (e) {
        if (!e.mfaRequired) rethrow;
        // No spinner behind the dialog: nothing is happening until the person answers.
        setState(() => _busy = false);
        if (!mounted || !await _confirmMfa()) return;
        setState(() => _busy = true);
        await ref.read(authServiceProvider).stepUp();
        result = await call();
      }
      if (!mounted) return;
      ref.invalidate(approvalsProvider);
      ref.invalidate(inboxProvider);
      final messenger = ScaffoldMessenger.of(context);
      context.pop();
      messenger.showSnackBar(SnackBar(content: Text(_outcome(m, result))));
    } on ApiException catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = e.status == 403 ? 'Only owners and approvers can decide merges.' : e.message;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = 'Multi-factor sign-in did not complete: $e';
        });
      }
    }
  }

  static String _outcome(MergeRequest m, MergeDecision r) => switch (r.status) {
        'merged' => 'Merged ${m.ticketKey}.',
        'rejected' => 'Rejected ${m.ticketKey}; the ticket is blocked.',
        'superseded' => 'New commits arrived on ${m.ticketKey}; a new approval will be requested.',
        'refused' => 'GitHub refused the merge of ${m.ticketKey}: ${r.error ?? 'see the web'}',
        _ => '${m.ticketKey}: ${r.status}.',
      };

  @override
  Widget build(BuildContext context) {
    final approvals = ref.watch(approvalsProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Merge approval')),
      body: approvals.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => ErrorView(error: e, onRetry: () => ref.invalidate(approvalsProvider)),
        data: (list) {
          final m = list.where((x) => x.id == widget.requestId).firstOrNull;
          if (m == null) {
            return const Center(
              child: Padding(
                padding: EdgeInsets.all(24),
                child: Text('This approval is no longer waiting.', key: Key('approval-gone')),
              ),
            );
          }
          return _body(context, m);
        },
      ),
    );
  }

  Widget _body(BuildContext context, MergeRequest m) {
    final readiness = ref.watch(readinessProvider((m.orgId, m.ticketRunId)));
    final trace = ref.watch(traceProvider((m.orgId, m.ticketId)));
    final run = trace.value?.runs.where((r) => r.id == m.ticketRunId).firstOrNull;
    final review = run == null || run.reviews.isEmpty
        ? null
        : run.reviews.reduce((a, b) => a.round >= b.round ? a : b);
    return ListView(
      key: const Key('approval-list'),
      children: [
        ListTile(
          title: Text('${m.ticketKey}: ${m.ticketTitle}', key: const Key('approval-title')),
          subtitle: Text(
            '${m.orgName} · PR #${m.prNumber} · commit ${m.shortSha}\n'
            'Approving merges exactly this commit through GitHub (branch protection still applies).',
          ),
          isThreeLine: true,
        ),
        Section(
          title: 'Quality gates',
          child: readiness.when(
            loading: () => const LinearProgressIndicator(),
            error: (e, _) => Text('Could not load the gates: $e'),
            data: (r) => GatesSection(readiness: r),
          ),
        ),
        Section(
          title: 'Builds',
          child: BuildsSection(orgId: m.orgId, runId: m.ticketRunId),
        ),
        Section(
          title: 'Independent review',
          child: trace.when(
            loading: () => const LinearProgressIndicator(),
            error: (e, _) => Text('Could not load the review: $e'),
            data: (_) => ReviewSection(review: review),
          ),
        ),
        Section(
          title: 'Ticket trace',
          child: trace.when(
            loading: () => const LinearProgressIndicator(),
            error: (e, _) => Text('Could not load the trace: $e'),
            data: (t) => TraceSection(trace: t),
          ),
        ),
        Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              TextField(
                key: const Key('decision-note'),
                controller: _note,
                maxLength: 2000,
                maxLines: 3,
                minLines: 1,
                decoration: const InputDecoration(
                  labelText: 'Note (required to reject)',
                  border: OutlineInputBorder(),
                ),
              ),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Text(
                    _error!,
                    key: const Key('decision-error'),
                    style: TextStyle(color: Theme.of(context).colorScheme.error),
                  ),
                ),
              if (_busy)
                const Center(child: CircularProgressIndicator())
              else
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(
                        key: const Key('reject'),
                        onPressed: () => _decide(m, approve: false),
                        child: const Text('Reject'),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: FilledButton(
                        key: const Key('approve'),
                        onPressed: () => _decide(m, approve: true),
                        child: const Text('Approve and merge'),
                      ),
                    ),
                  ],
                ),
            ],
          ),
        ),
      ],
    );
  }
}
