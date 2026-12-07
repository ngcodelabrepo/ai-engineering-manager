import 'package:flutter/material.dart';

import '../api/models.dart';

/// Gate list: what passed, what did not.
class GatesSection extends StatelessWidget {
  const GatesSection({super.key, required this.readiness});

  final Readiness readiness;

  static IconData _icon(String status) => switch (status) {
        'passed' => Icons.check_circle,
        'failed' => Icons.cancel,
        'skipped' => Icons.remove_circle_outline,
        _ => Icons.hourglass_empty,
      };

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          readiness.ready ? 'All gates passed' : 'Not ready: ${readiness.blockers.join('; ')}',
          key: const Key('gates-summary'),
          style: TextStyle(color: readiness.ready ? null : scheme.error),
        ),
        for (final g in readiness.gates)
          ListTile(
            dense: true,
            contentPadding: EdgeInsets.zero,
            leading: Icon(
              _icon(g.status),
              color: g.status == 'failed' ? scheme.error : (g.status == 'passed' ? Colors.green : null),
            ),
            title: Text(g.label),
            subtitle: Text('${g.status}${g.summary.isEmpty ? '' : ' · ${g.summary}'}'),
          ),
      ],
    );
  }
}

/// The latest independent review of a run.
class ReviewSection extends StatelessWidget {
  const ReviewSection({super.key, required this.review});

  final ReviewRound? review;

  @override
  Widget build(BuildContext context) {
    final r = review;
    if (r == null) return const Text('No review yet.');
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Round ${r.round}: ${(r.outcome ?? r.status).replaceAll('_', ' ')}'
          '${r.reviewerModel == null ? '' : ' · ${r.reviewerModel}'}',
          key: const Key('review-outcome'),
        ),
        if (r.summary != null && r.summary!.isNotEmpty)
          Padding(padding: const EdgeInsets.only(top: 4), child: Text(r.summary!)),
        for (final c in r.comments)
          ListTile(
            dense: true,
            contentPadding: EdgeInsets.zero,
            leading: Text(c.severity),
            title: Text(c.body),
            subtitle: c.path.isEmpty ? null : Text(c.line > 0 ? '${c.path}:${c.line}' : c.path),
          ),
      ],
    );
  }
}

/// The ticket's trace: criteria, runs, cost and the latest events.
class TraceSection extends StatelessWidget {
  const TraceSection({super.key, required this.trace});

  final TicketTrace trace;

  @override
  Widget build(BuildContext context) {
    final recent = trace.timeline.length > 8
        ? trace.timeline.sublist(trace.timeline.length - 8)
        : trace.timeline;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('Acceptance criteria', style: Theme.of(context).textTheme.titleSmall),
        for (final c in trace.acceptanceCriteria) Text('• $c'),
        const SizedBox(height: 8),
        Text(
          '${trace.runs.length} run(s) · US\$${trace.totalUsd.toStringAsFixed(2)} spent',
          key: const Key('trace-cost'),
        ),
        for (final run in trace.runs)
          Text(
            'Run ${run.attempt}: ${run.status.replaceAll('_', ' ')} on ${run.branch}'
            '${run.qaStatus == null ? '' : ' · QA ${run.qaStatus}'}'
            '${run.analysisStatus == null ? '' : ' · analysis ${run.analysisStatus}'}',
          ),
        const SizedBox(height: 8),
        Text('Latest events', style: Theme.of(context).textTheme.titleSmall),
        for (final e in recent) Text('${e.action.replaceAll(RegExp('[._]'), ' ')} · ${e.actor}'),
      ],
    );
  }
}

class Section extends StatelessWidget {
  const Section({super.key, required this.title, required this.child});

  final String title;
  final Widget child;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(title, style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 8),
            child,
          ],
        ),
      );
}
