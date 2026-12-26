/// The parts of the API's answers the app uses.
class Organization {
  const Organization({required this.id, required this.name, required this.slug, required this.role});

  factory Organization.fromJson(Map<String, dynamic> json) => Organization(
        id: json['id'] as String,
        name: json['name'] as String,
        slug: json['slug'] as String? ?? '',
        role: json['role'] as String? ?? '',
      );

  final String id;
  final String name;
  final String slug;
  final String role;
}

class Me {
  const Me({required this.email, required this.name, required this.organizations});

  factory Me.fromJson(Map<String, dynamic> json) {
    final user = json['user'] as Map<String, dynamic>? ?? const {};
    final orgs = json['organizations'] as List<dynamic>? ?? const [];
    return Me(
      email: user['email'] as String? ?? '',
      name: user['name'] as String? ?? '',
      organizations: [
        for (final o in orgs) Organization.fromJson(o as Map<String, dynamic>),
      ],
    );
  }

  final String email;
  final String name;
  final List<Organization> organizations;
}

class Project {
  const Project({required this.id, required this.name, required this.status, required this.description});

  factory Project.fromJson(Map<String, dynamic> json) => Project(
        id: json['id'] as String,
        name: json['name'] as String,
        status: json['status'] as String? ?? '',
        description: json['description'] as String? ?? '',
      );

  final String id;
  final String name;
  final String status;
  final String description;
}

/// A merge waiting for (or after) a person's decision; Supervised mode (MA-13).
class MergeRequest {
  const MergeRequest({
    required this.id,
    required this.orgId,
    required this.ticketId,
    required this.ticketRunId,
    required this.prNumber,
    required this.headSha,
    required this.status,
    required this.ticketKey,
    required this.ticketTitle,
    required this.branch,
    required this.prUrl,
    required this.createdAt,
    this.orgName = '',
    this.error,
  });

  factory MergeRequest.fromJson(Map<String, dynamic> json, {String orgName = ''}) {
    final ticket = json['ticket'] as Map<String, dynamic>? ?? const {};
    final run = json['run'] as Map<String, dynamic>? ?? const {};
    return MergeRequest(
      id: json['id'] as String,
      orgId: json['orgId'] as String,
      ticketId: json['ticketId'] as String,
      ticketRunId: json['ticketRunId'] as String,
      prNumber: (json['prNumber'] as num?)?.toInt() ?? 0,
      headSha: json['headSha'] as String? ?? '',
      status: json['status'] as String? ?? '',
      ticketKey: ticket['key'] as String? ?? '',
      ticketTitle: ticket['title'] as String? ?? '',
      branch: run['branch'] as String? ?? '',
      prUrl: run['prUrl'] as String?,
      createdAt: json['createdAt'] as String? ?? '',
      error: json['error'] as String?,
      orgName: orgName,
    );
  }

  final String id;
  final String orgId;
  final String orgName;
  final String ticketId;
  final String ticketRunId;
  final int prNumber;
  final String headSha;
  final String status;
  final String ticketKey;
  final String ticketTitle;
  final String branch;
  final String? prUrl;
  final String createdAt;
  final String? error;

  String get shortSha => headSha.length > 7 ? headSha.substring(0, 7) : headSha;
}

/// What happened after a decision.
class MergeDecision {
  const MergeDecision({required this.status, this.error});

  factory MergeDecision.fromJson(Map<String, dynamic> json) =>
      MergeDecision(status: json['status'] as String? ?? '', error: json['error'] as String?);

  final String status;
  final String? error;
}

class Gate {
  const Gate({
    required this.key,
    required this.label,
    required this.status,
    required this.critical,
    required this.summary,
  });

  factory Gate.fromJson(Map<String, dynamic> json) => Gate(
        key: json['key'] as String? ?? '',
        label: json['label'] as String? ?? '',
        status: json['status'] as String? ?? '',
        critical: json['critical'] as bool? ?? false,
        summary: json['summary'] as String? ?? '',
      );

  final String key;
  final String label;
  final String status;
  final bool critical;
  final String summary;
}

class Readiness {
  const Readiness({required this.ready, required this.blockers, required this.gates});

  factory Readiness.fromJson(Map<String, dynamic> json) => Readiness(
        ready: json['ready'] as bool? ?? false,
        blockers: [for (final b in json['blockers'] as List<dynamic>? ?? const []) b.toString()],
        gates: [
          for (final g in json['gates'] as List<dynamic>? ?? const [])
            Gate.fromJson(g as Map<String, dynamic>),
        ],
      );

  final bool ready;
  final List<String> blockers;
  final List<Gate> gates;
}

class ReviewComment {
  const ReviewComment({
    required this.severity,
    required this.path,
    required this.line,
    required this.body,
  });

  factory ReviewComment.fromJson(Map<String, dynamic> json) => ReviewComment(
        severity: json['severity'] as String? ?? '',
        path: json['path'] as String? ?? '',
        line: (json['line'] as num?)?.toInt() ?? 0,
        body: json['body'] as String? ?? '',
      );

  final String severity;
  final String path;
  final int line;
  final String body;
}

class ReviewRound {
  const ReviewRound({
    required this.round,
    required this.status,
    required this.outcome,
    required this.summary,
    required this.reviewerModel,
    required this.comments,
  });

  factory ReviewRound.fromJson(Map<String, dynamic> json) => ReviewRound(
        round: (json['round'] as num?)?.toInt() ?? 0,
        status: json['status'] as String? ?? '',
        outcome: json['outcome'] as String?,
        summary: json['summary'] as String?,
        reviewerModel: json['reviewerModel'] as String?,
        comments: [
          for (final c in json['comments'] as List<dynamic>? ?? const [])
            ReviewComment.fromJson(c as Map<String, dynamic>),
        ],
      );

  final int round;
  final String status;
  final String? outcome;
  final String? summary;
  final String? reviewerModel;
  final List<ReviewComment> comments;
}

class TraceRun {
  const TraceRun({
    required this.id,
    required this.attempt,
    required this.status,
    required this.branch,
    required this.qaStatus,
    this.analysisStatus,
    required this.reviews,
  });

  factory TraceRun.fromJson(Map<String, dynamic> json) {
    final qa = json['qa'] as Map<String, dynamic>? ?? const {};
    final analysis = json['analysis'] as Map<String, dynamic>? ?? const {};
    return TraceRun(
      id: json['id'] as String,
      attempt: (json['attempt'] as num?)?.toInt() ?? 0,
      status: json['status'] as String? ?? '',
      branch: json['branch'] as String? ?? '',
      qaStatus: qa['status'] as String?,
      analysisStatus: analysis['status'] as String?,
      reviews: [
        for (final r in json['reviews'] as List<dynamic>? ?? const [])
          ReviewRound.fromJson(r as Map<String, dynamic>),
      ],
    );
  }

  final String id;
  final int attempt;
  final String status;
  final String branch;
  final String? qaStatus;

  /// MC-4: the platform's static analysis (passed, failed or skipped).
  final String? analysisStatus;
  final List<ReviewRound> reviews;
}

class TimelineEntry {
  const TimelineEntry({required this.at, required this.action, required this.actor});

  factory TimelineEntry.fromJson(Map<String, dynamic> json) => TimelineEntry(
        at: json['at'] as String? ?? '',
        action: json['action'] as String? ?? '',
        actor: json['actor'] as String? ?? '',
      );

  final String at;
  final String action;
  final String actor;
}

/// The ticket trace (MA-15), the parts shown before a decision.
class TicketTrace {
  const TicketTrace({
    required this.key,
    required this.title,
    required this.status,
    required this.acceptanceCriteria,
    required this.totalUsd,
    required this.runs,
    required this.timeline,
  });

  factory TicketTrace.fromJson(Map<String, dynamic> json) {
    final ticket = json['ticket'] as Map<String, dynamic>? ?? const {};
    final costs = json['costs'] as Map<String, dynamic>? ?? const {};
    return TicketTrace(
      key: ticket['key'] as String? ?? '',
      title: ticket['title'] as String? ?? '',
      status: ticket['status'] as String? ?? '',
      acceptanceCriteria: [
        for (final c in ticket['acceptanceCriteria'] as List<dynamic>? ?? const []) c.toString(),
      ],
      totalUsd: (costs['totalUsd'] as num?)?.toDouble() ?? 0,
      runs: [
        for (final r in json['runs'] as List<dynamic>? ?? const [])
          TraceRun.fromJson(r as Map<String, dynamic>),
      ],
      timeline: [
        for (final e in json['timeline'] as List<dynamic>? ?? const [])
          TimelineEntry.fromJson(e as Map<String, dynamic>),
      ],
    );
  }

  final String key;
  final String title;
  final String status;
  final List<String> acceptanceCriteria;
  final double totalUsd;
  final List<TraceRun> runs;
  final List<TimelineEntry> timeline;
}

class AppNotification {
  const AppNotification({
    required this.id,
    required this.orgId,
    required this.orgName,
    required this.kind,
    required this.title,
    required this.body,
    required this.link,
    required this.read,
    required this.createdAt,
  });

  factory AppNotification.fromJson(Map<String, dynamic> json) => AppNotification(
        id: json['id'] as String,
        orgId: json['orgId'] as String? ?? '',
        orgName: json['orgName'] as String? ?? '',
        kind: json['kind'] as String? ?? '',
        title: json['title'] as String? ?? '',
        body: json['body'] as String? ?? '',
        link: json['link'] as String? ?? '',
        read: json['readAt'] != null,
        createdAt: json['createdAt'] as String? ?? '',
      );

  final String id;
  final String orgId;
  final String orgName;
  final String kind;
  final String title;
  final String body;
  final String link;
  final bool read;
  final String createdAt;
}

class Inbox {
  const Inbox({required this.unread, required this.items});

  factory Inbox.fromJson(Map<String, dynamic> json) => Inbox(
        unread: (json['unread'] as num?)?.toInt() ?? 0,
        items: [
          for (final n in json['items'] as List<dynamic>? ?? const [])
            AppNotification.fromJson(n as Map<String, dynamic>),
        ],
      );

  final int unread;
  final List<AppNotification> items;
}

/// MD-2/MD-5: an APK the platform built for a run.
class Build {
  const Build({
    required this.id,
    required this.name,
    required this.sizeBytes,
    required this.sha256,
    required this.headSha,
    required this.expiresAt,
    required this.deleted,
  });

  factory Build.fromJson(Map<String, dynamic> json) => Build(
        id: json['id'] as String,
        name: json['name'] as String? ?? 'app.apk',
        sizeBytes: (json['sizeBytes'] as num?)?.toInt() ?? 0,
        sha256: json['sha256'] as String? ?? '',
        headSha: json['headSha'] as String? ?? '',
        expiresAt: DateTime.tryParse(json['expiresAt'] as String? ?? '') ?? DateTime(0),
        deleted: json['deletedAt'] != null,
      );

  final String id;
  final String name;
  final int sizeBytes;
  final String sha256;
  final String headSha;
  final DateTime expiresAt;
  final bool deleted;

  bool available(DateTime now) => !deleted && expiresAt.isAfter(now);
}

/// MD-5: a file the repository's GitHub Actions run uploaded for the run's commit.
class CiArtifact {
  const CiArtifact({
    required this.name,
    required this.sizeBytes,
    required this.expired,
    required this.expiresAt,
    required this.digest,
    required this.runUrl,
  });

  factory CiArtifact.fromJson(Map<String, dynamic> json) => CiArtifact(
        name: json['name'] as String? ?? '',
        sizeBytes: (json['sizeBytes'] as num?)?.toInt() ?? 0,
        expired: json['expired'] as bool? ?? false,
        expiresAt: DateTime.tryParse(json['expiresAt'] as String? ?? ''),
        digest: json['digest'] as String?,
        runUrl: json['runUrl'] as String? ?? '',
      );

  final String name;
  final int sizeBytes;
  final bool expired;
  final DateTime? expiresAt;
  final String? digest;
  final String runUrl;
}

/// A run's builds: the platform's APKs and CI's artifacts.
class RunBuilds {
  const RunBuilds({required this.builds, required this.ci, this.ciProblem});

  final List<Build> builds;
  final List<CiArtifact> ci;

  /// Why CI's artifacts could not be listed (a missing permission, say), or null.
  final String? ciProblem;
}

/// "70.1 MB".
String formatBytes(int bytes) => bytes >= 1024 * 1024
    ? '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB'
    : '${(bytes / 1024).toStringAsFixed(0)} KB';
