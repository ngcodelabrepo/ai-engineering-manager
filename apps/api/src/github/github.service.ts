import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import {
  detectLanguage,
  profileFor,
  type Language,
  type LanguageProfile,
} from "../execution/languages.js";
import { ProjectsService } from "../projects/projects.service.js";
import {
  GITHUB_APP,
  GitHubNotConfigured,
  type GitHubApp,
  type RepoPermissions,
} from "./app-client.js";
import { AI_REF_PREFIX, GITHUB_TOKENS, type GitGrant, type GitHubTokens } from "./github-tokens.js";
import {
  installations,
  repositoryLinks,
  webhookDeliveries,
  type RepositoryLinkRow,
} from "./github.schema.js";

/** Push credentials: contents write only. Read: contents read only. Never admin. */
const PERMS: Record<GitGrant["mode"], RepoPermissions> = {
  push: { contents: "write", metadata: "read" },
  read: { contents: "read", metadata: "read" },
};

@Injectable()
export class GitHubService {
  /** Called after a delivery is stored (e.g. CI events refresh quality gates). */
  private readonly listeners: Array<
    (event: string, payload: Record<string, unknown>) => Promise<void>
  > = [];

  /** Installation tokens, reused until 5 minutes before expiry. Keyed by repo and mode. */
  private readonly tokenCache = new Map<string, { token: string; expiresAt: Date }>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(GITHUB_APP) private readonly app: GitHubApp,
    @Inject(GITHUB_TOKENS) private readonly tokens: GitHubTokens,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
  ) {}

  private requireApp() {
    if (!this.app.configured)
      throw new ServiceUnavailableException(new GitHubNotConfigured().message);
  }

  async overview(orgId: string) {
    const rows = await this.db
      .select()
      .from(installations)
      .where(and(eq(installations.orgId, orgId), isNull(installations.removedAt)));
    return {
      configured: this.app.configured,
      appSlug: this.app.slug || null,
      installations: rows.map((r) => ({
        id: r.id,
        githubInstallationId: r.githubInstallationId,
        accountLogin: r.accountLogin,
        accountType: r.accountType,
        suspended: r.suspended,
      })),
    };
  }

  /** Where to send the user to install the App; `state` binds the result to this org and user. */
  async installUrl(orgId: string, userId: string) {
    this.requireApp();
    const state = await this.tokens.mintInstallState(orgId, userId);
    return {
      url: `https://github.com/apps/${this.app.slug}/installations/new?state=${encodeURIComponent(state)}`,
    };
  }

  /** Called from the Setup URL after GitHub redirects back with installation_id and state. */
  async completeInstall(
    orgId: string,
    userId: string,
    githubInstallationId: number,
    state: string,
  ) {
    this.requireApp();
    let bound: { orgId: string; userId: string };
    try {
      bound = await this.tokens.verifyInstallState(state);
    } catch {
      throw new BadRequestException("The installation link expired or is invalid. Start again.");
    }
    if (bound.orgId !== orgId || bound.userId !== userId) {
      throw new ForbiddenException(
        "This installation was started by someone else or for another organisation.",
      );
    }
    const inst = await this.app.getInstallation(githubInstallationId);
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(installations)
        .where(
          and(eq(installations.githubInstallationId, inst.id), isNull(installations.removedAt)),
        );
      if (existing && existing.orgId !== orgId) {
        throw new ConflictException(
          "This GitHub installation is connected to another organisation.",
        );
      }
      if (existing) {
        const [row] = await tx
          .update(installations)
          .set({
            accountLogin: inst.accountLogin,
            accountType: inst.accountType,
            suspended: inst.suspended,
          })
          .where(eq(installations.id, existing.id))
          .returning();
        return row!;
      }
      const [row] = await tx
        .insert(installations)
        .values({
          orgId,
          githubInstallationId: inst.id,
          accountLogin: inst.accountLogin,
          accountType: inst.accountType,
          suspended: inst.suspended,
          installedBy: userId,
        })
        .returning();
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "github.installed",
        subject: { type: "github_installation", id: row!.id },
        payload: { githubInstallationId: inst.id, account: inst.accountLogin },
      });
      return row!;
    });
  }

  private async installation(orgId: string, id: string) {
    const [row] = await this.db
      .select()
      .from(installations)
      .where(
        and(
          eq(installations.orgId, orgId),
          eq(installations.id, id),
          isNull(installations.removedAt),
        ),
      );
    if (!row) throw new NotFoundException("GitHub installation not found");
    if (row.suspended) throw new ConflictException("This GitHub installation is suspended.");
    return row;
  }

  async listRepositories(orgId: string, installationId: string) {
    this.requireApp();
    const inst = await this.installation(orgId, installationId);
    const repos = await this.app.listInstallationRepositories(inst.githubInstallationId);
    const linked = repos.length
      ? await this.db
          .select({ repoId: repositoryLinks.githubRepoId, projectId: repositoryLinks.projectId })
          .from(repositoryLinks)
          .where(
            inArray(
              repositoryLinks.githubRepoId,
              repos.map((r) => r.id),
            ),
          )
      : [];
    return repos.map((r) => ({
      ...r,
      linkedProjectId: linked.find((l) => l.repoId === r.id)?.projectId ?? null,
    }));
  }

  async getLink(orgId: string, projectId: string): Promise<RepositoryLinkRow | null> {
    await this.projects.get(orgId, projectId);
    const [row] = await this.db
      .select()
      .from(repositoryLinks)
      .where(and(eq(repositoryLinks.orgId, orgId), eq(repositoryLinks.projectId, projectId)));
    return row ?? null;
  }

  async link(
    orgId: string,
    projectId: string,
    userId: string,
    installationId: string,
    repositoryId: number,
  ) {
    this.requireApp();
    await this.projects.get(orgId, projectId);
    const inst = await this.installation(orgId, installationId);
    // Only repositories the installation can actually reach.
    const repo = (await this.app.listInstallationRepositories(inst.githubInstallationId)).find(
      (r) => r.id === repositoryId,
    );
    if (!repo)
      throw new UnprocessableEntityException("That repository is not part of this installation.");
    // MC-1: recognise the language from the default branch's root files. A failure here leaves it
    // unknown; the first run detects it again.
    const language = await this.detect({
      installationId: inst.githubInstallationId,
      repositoryId: repo.id,
      fullName: repo.fullName,
      defaultBranch: repo.defaultBranch,
    });
    return this.db.transaction(async (tx) => {
      const [taken] = await tx
        .select()
        .from(repositoryLinks)
        .where(eq(repositoryLinks.githubRepoId, repo.id));
      if (taken && taken.projectId !== projectId) {
        throw new ConflictException("That repository is already linked to another project.");
      }
      await tx.delete(repositoryLinks).where(eq(repositoryLinks.projectId, projectId));
      const [row] = await tx
        .insert(repositoryLinks)
        .values({
          orgId,
          projectId,
          installationId: inst.id,
          githubRepoId: repo.id,
          fullName: repo.fullName,
          defaultBranch: repo.defaultBranch,
          private: repo.private,
          language,
          languageSource: language ? "detected" : null,
          linkedBy: userId,
        })
        .returning();
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "github.repository_linked",
        subject: { type: "project", id: projectId },
        payload: { repository: repo.fullName, githubRepoId: repo.id, language },
      });
      return row!;
    });
  }

  async unlink(orgId: string, projectId: string, userId: string) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .delete(repositoryLinks)
        .where(and(eq(repositoryLinks.orgId, orgId), eq(repositoryLinks.projectId, projectId)))
        .returning();
      if (!row) throw new NotFoundException("This project has no linked repository.");
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "github.repository_unlinked",
        subject: { type: "project", id: projectId },
        payload: { repository: row.fullName },
      });
      return { unlinked: row.fullName };
    });
  }

  /**
   * Git credentials for the git proxy (spec Part 16; plan doc: only the platform merges).
   * Push tokens can only update branches under `pushPrefix`, which must sit inside ai/.
   */
  async mintGitCredentials(
    orgId: string,
    projectId: string,
    grant: {
      mode: GitGrant["mode"];
      subject: string;
      pushPrefix?: string;
      /** "agent_run" when minted for an agent run (subject is the run ID). */
      actorType?: "user" | "agent_run";
      ttlSeconds?: number;
    },
    proxyBaseUrl: string,
  ) {
    const link = await this.getLink(orgId, projectId);
    if (!link)
      throw new ConflictException({ code: "no_repository", message: "Link a repository first." });
    const pushPrefix = grant.pushPrefix ?? AI_REF_PREFIX;
    if (!pushPrefix.startsWith(AI_REF_PREFIX)) {
      throw new UnprocessableEntityException(`pushPrefix must be under ${AI_REF_PREFIX}`);
    }
    const ttl = grant.ttlSeconds ?? 60 * 60;
    const token = await this.tokens.mintGit(
      { orgId, projectId, mode: grant.mode, pushPrefix, subject: grant.subject },
      ttl,
    );
    await this.db.transaction((tx) =>
      this.audit.append(tx, {
        orgId,
        actor: { type: grant.actorType ?? "user", id: grant.subject },
        action: "github.git_token_minted",
        subject: { type: "project", id: projectId },
        payload: { repository: link.fullName, mode: grant.mode, pushPrefix },
      }),
    );
    return {
      remoteUrl: `${proxyBaseUrl}/git/${projectId}`,
      username: "x-access-token",
      token,
      mode: grant.mode,
      pushPrefix,
      repository: link.fullName,
      expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
    };
  }

  /** For the git proxy: the linked repo and a GitHub token scoped to it. */
  async upstreamFor(grant: GitGrant) {
    this.requireApp();
    const [row] = await this.db
      .select({ link: repositoryLinks, inst: installations })
      .from(repositoryLinks)
      .innerJoin(installations, eq(installations.id, repositoryLinks.installationId))
      .where(
        and(eq(repositoryLinks.orgId, grant.orgId), eq(repositoryLinks.projectId, grant.projectId)),
      );
    if (!row || row.inst.removedAt || row.inst.suspended) return null;
    const key = `${row.link.githubRepoId}:${grant.mode}`;
    let cached = this.tokenCache.get(key);
    if (!cached || cached.expiresAt.getTime() - Date.now() < 5 * 60 * 1000) {
      cached = await this.app.repoToken(
        row.inst.githubInstallationId,
        row.link.githubRepoId,
        PERMS[grant.mode],
      );
      this.tokenCache.set(key, cached);
    }
    return { fullName: row.link.fullName, token: cached.token, gitBaseUrl: this.app.gitBaseUrl };
  }

  onWebhook(listener: (event: string, payload: Record<string, unknown>) => Promise<void>) {
    this.listeners.push(listener);
  }

  /** Stores a verified delivery once, applies installation changes, then tells listeners. */
  async handleWebhook(deliveryId: string, event: string, payload: Record<string, unknown>) {
    const result = await this.storeWebhook(deliveryId, event, payload);
    if (!result.duplicate) {
      for (const l of this.listeners) await l(event, payload).catch(() => undefined);
    }
    return result;
  }

  private async storeWebhook(deliveryId: string, event: string, payload: Record<string, unknown>) {
    const action = typeof payload.action === "string" ? payload.action : null;
    const installationId = (payload.installation as { id?: number } | undefined)?.id ?? null;
    return this.db.transaction(async (tx) => {
      const inserted = await tx
        .insert(webhookDeliveries)
        .values({ deliveryId, event, action, githubInstallationId: installationId, payload })
        .onConflictDoNothing()
        .returning({ id: webhookDeliveries.deliveryId });
      if (inserted.length === 0) return { duplicate: true };
      if (!installationId) return { duplicate: false };
      const [inst] = await tx
        .select()
        .from(installations)
        .where(
          and(
            eq(installations.githubInstallationId, installationId),
            isNull(installations.removedAt),
          ),
        );
      if (!inst) return { duplicate: false };

      const record = (what: string, extra: Record<string, unknown> = {}) =>
        this.audit.append(tx, {
          orgId: inst.orgId,
          actor: { type: "system", id: "github" },
          action: what,
          subject: { type: "github_installation", id: inst.id },
          payload: { deliveryId, ...extra },
        });
      if (event === "installation" && action === "deleted") {
        await tx.delete(repositoryLinks).where(eq(repositoryLinks.installationId, inst.id));
        await tx
          .update(installations)
          .set({ removedAt: new Date() })
          .where(eq(installations.id, inst.id));
        await record("github.uninstalled");
      } else if (event === "installation" && (action === "suspend" || action === "unsuspend")) {
        await tx
          .update(installations)
          .set({ suspended: action === "suspend" })
          .where(eq(installations.id, inst.id));
        await record(`github.${action}ed`);
      } else if (event === "installation_repositories" && action === "removed") {
        const ids = ((payload.repositories_removed as { id: number }[] | undefined) ?? []).map(
          (r) => r.id,
        );
        if (ids.length) {
          const gone = await tx
            .delete(repositoryLinks)
            .where(
              and(
                eq(repositoryLinks.installationId, inst.id),
                inArray(repositoryLinks.githubRepoId, ids),
              ),
            )
            .returning({ fullName: repositoryLinks.fullName });
          if (gone.length)
            await record("github.repository_access_removed", {
              repositories: gone.map((g) => g.fullName),
            });
        }
      }
      return { duplicate: false };
    });
  }

  /** Audit trail for every push through the proxy, allowed or refused. */
  async recordPush(grant: GitGrant, refs: string[], refused: Map<string, string> | null) {
    await this.db.transaction((tx) =>
      this.audit.append(tx, {
        orgId: grant.orgId,
        actor: { type: "user", id: grant.subject },
        action: refused ? "git.push_refused" : "git.push_forwarded",
        subject: { type: "project", id: grant.projectId },
        payload: { refs, ...(refused ? { reasons: Object.fromEntries(refused) } : {}) },
      }),
    );
  }

  /** Opens a pull request from an ai/ branch of the project's linked repository. */
  async openPullRequest(
    orgId: string,
    projectId: string,
    pr: { title: string; head: string; body: string },
    actor: { type: "user" | "agent_run"; id: string },
  ) {
    this.requireApp();
    const [row] = await this.db
      .select({ link: repositoryLinks, inst: installations })
      .from(repositoryLinks)
      .innerJoin(installations, eq(installations.id, repositoryLinks.installationId))
      .where(and(eq(repositoryLinks.orgId, orgId), eq(repositoryLinks.projectId, projectId)));
    if (!row || row.inst.removedAt || row.inst.suspended) {
      throw new ConflictException({
        code: "no_repository",
        message: "The project has no usable repository.",
      });
    }
    const opened = await this.app.createPullRequest(
      row.inst.githubInstallationId,
      row.link.githubRepoId,
      row.link.fullName,
      { ...pr, base: row.link.defaultBranch },
    );
    await this.db.transaction((tx) =>
      this.audit.append(tx, {
        orgId,
        actor,
        action: "github.pull_request_opened",
        subject: { type: "project", id: projectId },
        payload: {
          repository: row.link.fullName,
          head: pr.head,
          number: opened.number,
          url: opened.url,
        },
      }),
    );
    return { ...opened, repository: row.link.fullName, base: row.link.defaultBranch };
  }

  /** Detects a repository's language; null when it can't be read or nothing matches. */
  private async detect(ref: {
    installationId: number;
    repositoryId: number;
    fullName: string;
    defaultBranch: string;
  }): Promise<Language | null> {
    try {
      return detectLanguage(await this.app.listRootFiles(ref, ref.defaultBranch));
    } catch {
      return null;
    }
  }

  /**
   * MC-1: the language profile runs of this project use. A link made before detection existed is
   * detected now and remembered; when that is impossible the project is treated as TypeScript,
   * which is what every run used before.
   */
  async languageProfile(orgId: string, projectId: string): Promise<LanguageProfile> {
    const link = await this.getLink(orgId, projectId);
    if (!link)
      throw new ConflictException({ code: "no_repository", message: "Link a repository first." });
    if (link.language) return profileFor(link.language);
    const ref = await this.repoRef(orgId, projectId);
    const detected = ref ? await this.detect(ref) : null;
    if (detected) {
      await this.db
        .update(repositoryLinks)
        .set({ language: detected, languageSource: "detected" })
        .where(and(eq(repositoryLinks.id, link.id), isNull(repositoryLinks.language)));
    }
    return profileFor(detected);
  }

  /** An admin's choice of language, when detection got it wrong. */
  async setLanguage(orgId: string, projectId: string, userId: string, language: Language) {
    return this.db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(repositoryLinks)
        .where(and(eq(repositoryLinks.orgId, orgId), eq(repositoryLinks.projectId, projectId)));
      if (!before) throw new NotFoundException("This project has no linked repository.");
      const [row] = await tx
        .update(repositoryLinks)
        .set({ language, languageSource: "manual" })
        .where(eq(repositoryLinks.id, before.id))
        .returning();
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "github.repository_language_set",
        subject: { type: "project", id: projectId },
        payload: { from: before.language, to: language, repository: before.fullName },
      });
      return row!;
    });
  }

  /** Back to the detected language (re-detected from the repository now). */
  async redetectLanguage(orgId: string, projectId: string, userId: string) {
    const link = await this.getLink(orgId, projectId);
    if (!link) throw new NotFoundException("This project has no linked repository.");
    const ref = await this.repoRef(orgId, projectId);
    if (!ref) throw new ServiceUnavailableException("The repository can't be reached right now.");
    const detected = await this.detect(ref);
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(repositoryLinks)
        .set({ language: detected, languageSource: detected ? "detected" : null })
        .where(eq(repositoryLinks.id, link.id))
        .returning();
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "github.repository_language_set",
        subject: { type: "project", id: projectId },
        payload: { from: link.language, to: detected, detected: true, repository: link.fullName },
      });
      return row!;
    });
  }

  /** The project's repository as the App sees it, or null when none is usable. */
  async repoRef(orgId: string, projectId: string) {
    if (!this.app.configured) return null;
    const [row] = await this.db
      .select({ link: repositoryLinks, inst: installations })
      .from(repositoryLinks)
      .innerJoin(installations, eq(installations.id, repositoryLinks.installationId))
      .where(and(eq(repositoryLinks.orgId, orgId), eq(repositoryLinks.projectId, projectId)));
    if (!row || row.inst.removedAt || row.inst.suspended) return null;
    return {
      installationId: row.inst.githubInstallationId,
      repositoryId: row.link.githubRepoId,
      fullName: row.link.fullName,
      defaultBranch: row.link.defaultBranch,
    };
  }

  /** The App client, for modules that work on a repository resolved with repoRef. */
  get client(): GitHubApp {
    return this.app;
  }
}
