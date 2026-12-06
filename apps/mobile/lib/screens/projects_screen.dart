import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../state/providers.dart';
import 'common.dart';

class ProjectsScreen extends ConsumerWidget {
  const ProjectsScreen({super.key, required this.orgId});

  final String orgId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final projects = ref.watch(projectsProvider(orgId));
    final orgName = ref.watch(meProvider).value?.organizations
            .where((o) => o.id == orgId)
            .map((o) => o.name)
            .firstOrNull ??
        'Projects';
    return Scaffold(
      appBar: AppBar(title: Text(orgName)),
      body: projects.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => ErrorView(error: e, onRetry: () => ref.invalidate(projectsProvider(orgId))),
        data: (list) => RefreshIndicator(
          onRefresh: () => ref.refresh(projectsProvider(orgId).future),
          child: ListView(
            children: list.isEmpty
                ? const [
                    Padding(
                      padding: EdgeInsets.all(24),
                      child: Text('No projects yet.'),
                    ),
                  ]
                : [
                    for (final p in list)
                      ListTile(
                        key: Key('project-${p.id}'),
                        title: Text(p.name),
                        subtitle: Text(p.status),
                      ),
                  ],
          ),
        ),
      ),
    );
  }
}
