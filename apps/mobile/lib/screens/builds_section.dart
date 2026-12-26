import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/models.dart';
import '../state/providers.dart';

/// MD-5: a run's builds. On Android, "Download APK" asks the platform for a 15-minute link and
/// opens it in the browser, which downloads the APK and offers to install it.
class BuildsSection extends ConsumerStatefulWidget {
  const BuildsSection({super.key, required this.orgId, required this.runId});

  final String orgId;
  final String runId;

  @override
  ConsumerState<BuildsSection> createState() => _BuildsSectionState();
}

class _BuildsSectionState extends ConsumerState<BuildsSection> {
  String? _opening;

  Future<void> _download(Build b) async {
    setState(() => _opening = b.id);
    final messenger = ScaffoldMessenger.of(context);
    try {
      final url = await ref.read(apiClientProvider).buildDownloadUrl(widget.orgId, b.id);
      final opened = await ref.read(urlOpenerProvider).open(url);
      if (!opened) messenger.showSnackBar(const SnackBar(content: Text('No app could open the download.')));
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text('Download failed: $e')));
    } finally {
      if (mounted) setState(() => _opening = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final builds = ref.watch(buildsProvider((widget.orgId, widget.runId)));
    final android = ref.watch(isAndroidProvider);
    return builds.when(
      loading: () => const LinearProgressIndicator(),
      error: (e, _) => Text('Could not load the builds: $e'),
      data: (r) {
        if (r.builds.isEmpty && r.ci.isEmpty) {
          return Text(r.ciProblem ?? 'No builds for this run.', key: const Key('no-builds'));
        }
        final now = DateTime.now();
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            for (final b in r.builds)
              ListTile(
                key: Key('build-${b.id}'),
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.android),
                title: Text(b.name),
                subtitle: Text(
                  '${formatBytes(b.sizeBytes)}'
                  '${b.headSha.isEmpty ? '' : ' · ${_short(b.headSha, n: 7, ellipsis: false)}'}'
                  ' · SHA-256 ${_short(b.sha256)}\n'
                  '${b.available(now) ? 'Kept until ${_date(b.expiresAt)}' : 'Expired'}',
                ),
                isThreeLine: true,
                trailing: !b.available(now)
                    ? null
                    : android
                        ? FilledButton(
                            key: Key('download-${b.id}'),
                            onPressed: _opening == null ? () => _download(b) : null,
                            child: Text(_opening == b.id ? 'Opening…' : 'Download APK'),
                          )
                        : const Text('Install on Android', key: Key('android-only')),
              ),
            for (final a in r.ci)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.inventory_2_outlined),
                title: Text(a.name),
                subtitle: Text(
                  'CI · ${formatBytes(a.sizeBytes)}'
                  '${a.digest == null ? '' : ' · SHA-256 ${_short(a.digest!.replaceFirst('sha256:', ''))}'}'
                  '${a.expired ? ' · expired' : a.expiresAt == null ? '' : ' · kept until ${_date(a.expiresAt!)}'}',
                ),
                trailing: a.expired || a.runUrl.isEmpty
                    ? null
                    : TextButton(
                        onPressed: () => ref.read(urlOpenerProvider).open(a.runUrl),
                        child: const Text('GitHub'),
                      ),
              ),
            if (r.ciProblem != null && (r.builds.isNotEmpty || r.ci.isNotEmpty))
              Text(r.ciProblem!, style: Theme.of(context).textTheme.bodySmall),
          ],
        );
      },
    );
  }

  static String _short(String s, {int n = 12, bool ellipsis = true}) =>
      s.length <= n ? s : '${s.substring(0, n)}${ellipsis ? '…' : ''}';

  static String _date(DateTime d) {
    final l = d.toLocal();
    return '${l.year}-${l.month.toString().padLeft(2, '0')}-${l.day.toString().padLeft(2, '0')}';
  }
}
