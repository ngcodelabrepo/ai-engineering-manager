import { ConflictException, Inject, Injectable } from "@nestjs/common";
import { and, eq } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { GitHubApiError, type RepoRef } from "./app-client.js";
import {
  declaredChecks,
  flutterChecks,
  flutterWorkflowYaml,
  FLUTTER_WORKFLOW_DIR,
  FLUTTER_WORKFLOW_FILE,
  FLUTTER_WORKFLOW_PATH,
  pinnedFlutter,
} from "./flutter-ci-workflow.js";
import { GitHubService } from "./github.service.js";
import { repositoryLinks } from "./github.schema.js";

export interface CiWorkflowStatus {
  /** Only Flutter (Dart) repositories get this workflow. */
  eligible: boolean;
  reason: string | null;
  path: string;
  /** The platform's workflow is on the default branch. */
  installed: boolean;
  /** Other workflow files on the default branch: the repository's own CI. */
  otherWorkflows: string[];
  /** The checks the gates wait for once it is installed. */
  checks: string[];
  proposal: {
    number: number;
    url: string;
    proposedAt: string | null;
    state: "open" | "merged" | "closed" | "unknown";
  } | null;
}

const isWorkflowFile = (n: string) => /\.ya?ml$/.test(n);

/**
 * MD-3: proposes the platform's GitHub Actions workflow for a Flutter repository, as a pull request
 * a person reviews and merges, and tells the gates which checks it reports. A repository with its
 * own workflows is left alone unless an admin asks for the platform's alongside them; existing
 * workflow files are never changed.
 */
@Injectable()
export class CiWorkflowService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(GitHubService) private readonly github: GitHubService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async status(orgId: string, projectId: string): Promise<CiWorkflowStatus> {
    const { repo, link, eligible } = await this.context(orgId, projectId);
    const names = (
      await this.github.client.listDirectory(repo, repo.defaultBranch, FLUTTER_WORKFLOW_DIR)
    ).filter(isWorkflowFile);
    const installed = names.includes(FLUTTER_WORKFLOW_FILE);
    const yaml = installed
      ? await this.github.client.readFile(repo, repo.defaultBranch, FLUTTER_WORKFLOW_PATH)
      : null;
    let proposal: CiWorkflowStatus["proposal"] = null;
    if (link.ciWorkflowPrNumber && link.ciWorkflowPrUrl) {
      let state: "open" | "merged" | "closed" | "unknown" = "unknown";
      try {
        const pr = await this.github.client.getPullRequest(repo, link.ciWorkflowPrNumber);
        state = pr.merged ? "merged" : pr.state;
      } catch {
        // Shown as unknown; the link still works.
      }
      proposal = {
        number: link.ciWorkflowPrNumber,
        url: link.ciWorkflowPrUrl,
        proposedAt: link.ciWorkflowProposedAt?.toISOString() ?? null,
        state,
      };
    }
    return {
      eligible,
      reason: eligible ? null : "Only Flutter (Dart) repositories get this workflow.",
      path: FLUTTER_WORKFLOW_PATH,
      installed,
      otherWorkflows: names.filter((n) => n !== FLUTTER_WORKFLOW_FILE),
      checks: (yaml ? declaredChecks(yaml) : null) ?? flutterChecks({ ios: true }),
      proposal,
    };
  }

  /** Opens the pull request that adds the workflow. */
  async propose(
    orgId: string,
    projectId: string,
    userId: string,
    opts: { ios: boolean; alongsideExisting: boolean },
  ) {
    const status = await this.status(orgId, projectId);
    if (!status.eligible) {
      throw new ConflictException({ code: "not_flutter", message: status.reason });
    }
    if (status.installed) {
      throw new ConflictException({
        code: "already_installed",
        message: `${FLUTTER_WORKFLOW_PATH} is already on the default branch.`,
      });
    }
    if (status.proposal?.state === "open") {
      throw new ConflictException({
        code: "already_proposed",
        message: `It is already proposed in pull request #${status.proposal.number}.`,
        url: status.proposal.url,
      });
    }
    if (status.otherWorkflows.length > 0 && !opts.alongsideExisting) {
      throw new ConflictException({
        code: "has_own_workflow",
        message: `The repository has its own workflows (${status.otherWorkflows.join(", ")}), so it is left alone. An admin can add the platform's alongside them.`,
        workflows: status.otherWorkflows,
      });
    }

    const { repo } = await this.context(orgId, projectId);
    const checks = flutterChecks(opts);
    const branch = `ai/ci/flutter-workflow-${Date.now().toString(36)}`;
    const flutterVersion = pinnedFlutter(
      await this.github.client.readFile(repo, repo.defaultBranch, "pubspec.yaml"),
    );
    try {
      await this.github.client.commitFiles(
        repo,
        branch,
        repo.defaultBranch,
        { [FLUTTER_WORKFLOW_PATH]: flutterWorkflowYaml({ ios: opts.ios, flutterVersion }) },
        "Add the Flutter CI workflow (analyze, tests, Android emulator tests, iOS build)",
      );
    } catch (err) {
      if (err instanceof GitHubApiError && [403, 404, 422].includes(err.status)) {
        throw new ConflictException({
          code: "workflows_permission_missing",
          message:
            "GitHub refused to write the workflow. The GitHub App needs the Workflows: Read and write permission, accepted on the installation (see docs/github-app.md).",
          detail: err.message,
        });
      }
      throw err;
    }
    let pr: Awaited<ReturnType<GitHubService["openPullRequest"]>>;
    try {
      pr = await this.github.openPullRequest(
        orgId,
        projectId,
        {
          title:
            "Add Flutter CI: analyze, tests, Android emulator tests" +
            (opts.ios ? ", iOS build" : ""),
          head: branch,
          body: prBody(checks, opts, status.otherWorkflows, flutterVersion),
        },
        { type: "user", id: userId },
      );
    } catch (err) {
      // Don't leave a branch with nobody's pull request behind; a retry makes a new one.
      await this.github.client
        .deleteBranch(repo.installationId, repo.repositoryId, repo.fullName, branch)
        .catch(() => undefined);
      if (err instanceof GitHubApiError) {
        throw new ConflictException({
          code: "pull_request_failed",
          message: `GitHub would not open the pull request: ${err.message}. ${
            err.status === 403
              ? "Check that the GitHub App has Pull requests: Read and write, accepted on the installation."
              : ""
          }`.trim(),
          detail: err.message,
        });
      }
      throw err;
    }
    await this.db.transaction(async (tx) => {
      await tx
        .update(repositoryLinks)
        .set({
          ciWorkflowPrNumber: pr.number,
          ciWorkflowPrUrl: pr.url,
          ciWorkflowProposedAt: new Date(),
        })
        .where(and(eq(repositoryLinks.orgId, orgId), eq(repositoryLinks.projectId, projectId)));
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "github.ci_workflow_proposed",
        subject: { type: "project", id: projectId },
        payload: {
          repository: pr.repository,
          number: pr.number,
          url: pr.url,
          ios: opts.ios,
          alongside: status.otherWorkflows,
        },
      });
    });
    return { number: pr.number, url: pr.url, branch, path: FLUTTER_WORKFLOW_PATH, checks };
  }

  /**
   * The checks the gates should wait for on a commit: those the platform's workflow declares, when
   * the commit has it. Empty for anything else (only Flutter repositories are looked at).
   */
  async expectedChecks(orgId: string, projectId: string, repo: RepoRef, sha: string) {
    const link = await this.github.getLink(orgId, projectId);
    if (link?.language !== "dart") return [];
    try {
      const yaml = await this.github.client.readFile(repo, sha, FLUTTER_WORKFLOW_PATH);
      return yaml ? (declaredChecks(yaml) ?? []) : [];
    } catch {
      return [];
    }
  }

  private async context(orgId: string, projectId: string) {
    const link = await this.github.getLink(orgId, projectId);
    const repo = await this.github.repoRef(orgId, projectId);
    if (!link || !repo) {
      throw new ConflictException({
        code: "no_repository",
        message: "The project has no usable repository.",
      });
    }
    const profile = await this.github.languageProfile(orgId, projectId);
    return { link, repo, eligible: profile.language === "dart" };
  }
}

function prBody(
  checks: string[],
  opts: { ios: boolean },
  others: string[],
  flutterVersion: string | null,
) {
  return [
    "Adds `" +
      FLUTTER_WORKFLOW_PATH +
      "`, proposed by AI Engineering Manager. **Nothing merges this but you.**",
    "",
    "On every pull request it runs:",
    "- **Analyze and test:** `flutter analyze` and `flutter test`.",
    "- **Android integration tests:** builds the debug APK (uploaded as an artifact), then runs `integration_test/` on an Android emulator (API 34). With no `integration_test/` folder the emulator is not started.",
    ...(opts.ios
      ? [
          "- **iOS build (no code signing):** `flutter build ios --release --no-codesign` on a macOS runner; the unsigned `Runner.app` is uploaded as an artifact. macOS runners cost ten times the minutes of Linux ones.",
        ]
      : []),
    "",
    `Once merged, the platform's quality gates wait for these checks on its pull requests: ${checks
      .map((c) => `\`${c}\``)
      .join(
        ", ",
      )}. They are listed on the file's \`# aiem-checks:\` line; keep it in step if you rename or remove a job.`,
    ...(others.length
      ? [
          "",
          `Your existing workflows (${others.map((o) => `\`${o}\``).join(", ")}) are not changed; an admin asked for this one alongside them.`,
        ]
      : []),
    "",
    `Actions are pinned to commit SHAs. Flutter: ${
      flutterVersion
        ? `${flutterVersion}, as your pubspec.yaml asks.`
        : "the latest stable release. To pin one, put an exact version under `environment: flutter:` in pubspec.yaml and propose the workflow again."
    }`,
  ].join("\n");
}
