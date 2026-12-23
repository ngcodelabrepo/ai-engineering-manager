import { createHash } from "node:crypto";
import {
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { and, asc, eq, isNull, lt } from "drizzle-orm";
import { DB, type Db } from "../db/client.js";
import { GitHubApiError } from "../github/app-client.js";
import { GitHubService } from "../github/github.service.js";
import { WEB_BASE_URL } from "../notifications/notifications.service.js";
import { STORAGE, type Storage } from "../storage/storage.js";
import { EXECUTION_CONFIG, type ExecutionConfig } from "./config.js";
import {
  buildArtifacts,
  ticketRuns,
  type BuildArtifactRow,
  type TicketRunRow,
} from "./execution.schema.js";

const DAY_MS = 24 * 60 * 60_000;

/** MD-2: files runs build (debug APKs): stored, listed, downloaded, and removed when they expire. */
@Injectable()
export class BuildsService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: Storage,
    @Inject(WEB_BASE_URL) private readonly webBaseUrl: string,
    @Inject(GitHubService) private readonly github: GitHubService,
    @Inject(EXECUTION_CONFIG) private readonly config: ExecutionConfig,
  ) {}

  onModuleInit() {
    const every = this.config.buildCleanupMs ?? 60 * 60_000;
    if (every > 0) {
      this.timer = setInterval(() => void this.removeExpired().catch(() => undefined), every);
      this.timer.unref();
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  get retentionDays() {
    return this.config.buildRetentionDays ?? 14;
  }

  /** Stores a run's APK and records it. */
  async storeApk(
    run: TicketRunRow,
    apk: Buffer,
    name = "app-debug.apk",
  ): Promise<BuildArtifactRow> {
    const sha256 = createHash("sha256").update(apk).digest("hex");
    const [row] = await this.db
      .insert(buildArtifacts)
      .values({
        orgId: run.orgId,
        ticketRunId: run.id,
        kind: "apk",
        name,
        sizeBytes: apk.length,
        sha256,
        storageKey: "",
        headSha: run.headSha,
        expiresAt: new Date(Date.now() + this.retentionDays * DAY_MS),
      })
      .returning();
    const key = `builds/${run.orgId}/${run.id}/${row!.id}/${name}`;
    await this.storage.put(key, apk, "application/vnd.android.package-archive");
    const [stored] = await this.db
      .update(buildArtifacts)
      .set({ storageKey: key })
      .where(eq(buildArtifacts.id, row!.id))
      .returning();
    return stored!;
  }

  /** Records the commit a build ended up on (it is built before the push). */
  async attachHead(id: string, headSha: string) {
    const [row] = await this.db
      .update(buildArtifacts)
      .set({ headSha })
      .where(eq(buildArtifacts.id, id))
      .returning();
    return row;
  }

  list(orgId: string, runId: string) {
    return this.db
      .select({
        id: buildArtifacts.id,
        kind: buildArtifacts.kind,
        name: buildArtifacts.name,
        sizeBytes: buildArtifacts.sizeBytes,
        sha256: buildArtifacts.sha256,
        headSha: buildArtifacts.headSha,
        expiresAt: buildArtifacts.expiresAt,
        deletedAt: buildArtifacts.deletedAt,
        createdAt: buildArtifacts.createdAt,
      })
      .from(buildArtifacts)
      .where(and(eq(buildArtifacts.orgId, orgId), eq(buildArtifacts.ticketRunId, runId)))
      .orderBy(asc(buildArtifacts.createdAt));
  }

  /**
   * MD-3: what the repository's GitHub Actions runs uploaded for the run's commit (the Flutter
   * workflow's APK and unsigned iOS app). Linked to GitHub, where people signed in can download.
   */
  async ciArtifacts(orgId: string, runId: string) {
    const [run] = await this.db
      .select({ projectId: ticketRuns.projectId, headSha: ticketRuns.headSha })
      .from(ticketRuns)
      .where(and(eq(ticketRuns.orgId, orgId), eq(ticketRuns.id, runId)));
    if (!run) throw new NotFoundException("No such run.");
    // Nothing to look up yet: no commit, or no repository (nothing to show, not an error).
    const repo = run.headSha ? await this.github.repoRef(orgId, run.projectId) : null;
    if (!repo || !run.headSha) return { available: true, reason: null, artifacts: [] };
    try {
      const artifacts = await this.github.client.workflowArtifacts(repo, run.headSha);
      return { available: true, reason: null, artifacts };
    } catch (err) {
      const reason =
        err instanceof GitHubApiError && err.status === 403
          ? "The GitHub App needs the Actions: Read-only permission to list CI artifacts (see docs/github-app.md)."
          : `Could not read GitHub Actions: ${err instanceof Error ? err.message : String(err)}`;
      return { available: false, reason, artifacts: [] };
    }
  }

  /** A short-lived download link (15 minutes); expired builds are gone. */
  async downloadUrl(orgId: string, artifactId: string) {
    const [row] = await this.db
      .select()
      .from(buildArtifacts)
      .where(and(eq(buildArtifacts.orgId, orgId), eq(buildArtifacts.id, artifactId)));
    if (!row || !row.storageKey) throw new NotFoundException("No such build.");
    if (row.deletedAt || row.expiresAt.getTime() <= Date.now()) {
      throw new GoneException("This build has expired.");
    }
    return {
      url: await this.storage.presignGet(row.storageKey, row.name),
      expiresInSeconds: 900,
      name: row.name,
      sizeBytes: row.sizeBytes,
      sha256: row.sha256,
    };
  }

  /** Removes expired builds from storage; the records stay (marked deleted). */
  async removeExpired(now = new Date()): Promise<number> {
    const expired = await this.db
      .select()
      .from(buildArtifacts)
      .where(and(lt(buildArtifacts.expiresAt, now), isNull(buildArtifacts.deletedAt)));
    for (const row of expired) {
      if (row.storageKey) await this.storage.delete(row.storageKey);
      await this.db
        .update(buildArtifacts)
        .set({ deletedAt: now })
        .where(eq(buildArtifacts.id, row.id));
    }
    return expired.length;
  }

  /** Tells the pull request where to find the build (the file stays behind the platform's login). */
  async commentOnPullRequest(run: TicketRunRow, artifact: BuildArtifactRow) {
    if (!run.prNumber) return;
    const ref = await this.github.repoRef(run.orgId, run.projectId);
    if (!ref) return;
    const mb = (artifact.sizeBytes / (1024 * 1024)).toFixed(1);
    await this.github.client.createIssueComment(
      ref,
      run.prNumber,
      [
        `**Debug APK built** for ${artifact.headSha?.slice(0, 7) ?? "this change"}: \`${artifact.name}\`, ${mb} MB.`,
        `SHA-256 \`${artifact.sha256}\``,
        "",
        `Download it from the run: ${this.webBaseUrl}/orgs/${run.orgId}/ticket-runs/${run.id} (kept ${this.retentionDays} days).`,
      ].join("\n"),
    );
  }
}
