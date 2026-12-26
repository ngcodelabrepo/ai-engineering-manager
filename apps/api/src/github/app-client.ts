import { SignJWT, importPKCS8 } from "jose";
import { createPrivateKey } from "node:crypto";

/** Nest injection token for the GitHub App client. */
export const GITHUB_APP = Symbol("GITHUB_APP");

export interface GitHubInstallation {
  id: number;
  accountLogin: string;
  accountType: string;
  suspended: boolean;
}
export interface GitHubRepository {
  id: number;
  fullName: string;
  defaultBranch: string;
  private: boolean;
}
export type RepoPermissions = Partial<
  Record<
    | "contents"
    | "pull_requests"
    | "issues"
    | "checks"
    | "statuses"
    | "metadata"
    /** MD-3: writing files under .github/workflows (GitHub requires it on top of contents). */
    | "workflows"
    /** MD-3: reading GitHub Actions runs and their artifacts. */
    | "actions",
    "read" | "write"
  >
>;
export interface PullRequestInput {
  title: string;
  /** Branch name (must start with ai/). */
  head: string;
  base: string;
  body: string;
}
export interface PullRequest {
  number: number;
  url: string;
}
export interface PullRequestFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  /** Unified diff of the file; absent for binary or very large files. */
  patch?: string;
}
export interface CheckRun {
  name: string;
  /** queued, in_progress, completed, ... */
  status: string;
  /** success, failure, neutral, cancelled, skipped, timed_out, action_required, stale, null */
  conclusion: string | null;
  detailsUrl: string | null;
  app: string | null;
}
/** MD-3: a file a GitHub Actions run uploaded. */
export interface WorkflowArtifact {
  name: string;
  sizeBytes: number;
  expired: boolean;
  expiresAt: string | null;
  /** MD-5: GitHub's checksum of the zip ("sha256:…"), when it gives one. */
  digest: string | null;
  /** The workflow run's page, where people signed in to GitHub can download it. */
  runUrl: string;
  workflowName: string;
}
export interface ReviewInput {
  commitId: string;
  body: string;
  comments: { path: string; line: number; body: string }[];
}
export type CommitState = "pending" | "success" | "failure" | "error";
export interface PullRequestState {
  state: "open" | "closed";
  merged: boolean;
  headSha: string;
  headRef: string;
  baseRef: string;
}
export interface PullRequestCommit {
  sha: string;
  message: string;
  author: string;
  date: string;
}
export interface MergeInput {
  /** Merge only if the PR head is still exactly this commit (GitHub checks it). */
  sha: string;
  method: "squash" | "merge" | "rebase";
  title: string;
  message: string;
}
export interface RepoRef {
  installationId: number;
  repositoryId: number;
  fullName: string;
}
export interface RepoToken {
  token: string;
  expiresAt: Date;
}

/**
 * What the platform needs from GitHub as an App (spec Part 16). Installation tokens are always
 * minted for ONE repository with the smallest permissions; GitHub cannot limit them to a
 * branch, which is why agents only ever see git-proxy tokens (git-proxy.controller.ts).
 */
export interface GitHubApp {
  readonly configured: boolean;
  readonly slug: string;
  /** Base URL for git over HTTPS, e.g. https://github.com (tests point it at a local server). */
  readonly gitBaseUrl: string;
  getInstallation(installationId: number): Promise<GitHubInstallation>;
  /** Installations of this App (used by setup checks and the live test). */
  listInstallations(): Promise<GitHubInstallation[]>;
  /** Opens a pull request from an ai/ branch, with a token scoped to pull requests only. */
  createPullRequest(
    installationId: number,
    repositoryId: number,
    fullName: string,
    pr: PullRequestInput,
  ): Promise<PullRequest>;
  /** The files a pull request changes, with their patches. */
  pullRequestFiles(repo: RepoRef, number: number): Promise<PullRequestFile[]>;
  /** CI check runs reported on a commit (checks: read). */
  checkRuns(repo: RepoRef, sha: string): Promise<CheckRun[]>;
  /** Posts a review (as comments; the platform's own gates decide merging). */
  createReview(repo: RepoRef, number: number, review: ReviewInput): Promise<{ id: number }>;
  /** MD-2: a plain comment on a pull request (pull_requests: write). */
  createIssueComment(repo: RepoRef, number: number, body: string): Promise<{ id: number }>;
  /** Sets a commit status (statuses: write), so branch protection can require it. */
  setCommitStatus(
    repo: RepoRef,
    sha: string,
    status: { state: CommitState; context: string; description: string; targetUrl?: string },
  ): Promise<void>;
  /** A pull request's live state. */
  getPullRequest(repo: RepoRef, number: number): Promise<PullRequestState>;
  /** A pull request's commits, oldest first (GitHub returns at most 250). */
  listPullRequestCommits(repo: RepoRef, number: number): Promise<PullRequestCommit[]>;
  /**
   * Merges through GitHub's own merge API, so branch protection and required checks apply.
   * There is no admin override: the App has no administration permission and never asks for it.
   */
  mergePullRequest(repo: RepoRef, number: number, merge: MergeInput): Promise<{ sha: string }>;
  /**
   * Commits files on top of `base` as a new ai/ branch, through GitHub's git data API (contents:
   * write). Used to set up known changes (evaluation fixtures); refuses anything but ai/ branches.
   */
  commitFiles(
    repo: RepoRef,
    branch: string,
    base: string,
    files: Record<string, string>,
    message: string,
  ): Promise<string>;
  /** Closes a pull request without merging (pull_requests: write). */
  closePullRequest(repo: RepoRef, number: number): Promise<void>;
  /** Deletes an ai/ branch (cleanup after merge or abandon). Refuses anything else. */
  deleteBranch(
    installationId: number,
    repositoryId: number,
    fullName: string,
    branch: string,
  ): Promise<void>;
  listInstallationRepositories(installationId: number): Promise<GitHubRepository[]>;
  /** MC-1: names of the files and folders at the root of a branch (contents: read). */
  listRootFiles(repo: RepoRef, ref: string): Promise<string[]>;
  /** MD-3: names in a folder at a ref; empty when the folder does not exist (contents: read). */
  listDirectory(repo: RepoRef, ref: string, path: string): Promise<string[]>;
  /** MD-3: a text file at a ref, or null when there is none (contents: read). */
  readFile(repo: RepoRef, ref: string, path: string): Promise<string | null>;
  /** MD-3: what the GitHub Actions runs of a commit uploaded (actions: read). */
  workflowArtifacts(repo: RepoRef, sha: string): Promise<WorkflowArtifact[]>;
  repoToken(
    installationId: number,
    repositoryId: number,
    permissions: RepoPermissions,
  ): Promise<RepoToken>;
}

export class GitHubNotConfigured extends Error {
  constructor() {
    super(
      "The GitHub App is not configured (set GITHUB_APP_ID, GITHUB_APP_SLUG and the private key).",
    );
  }
}

/** Used when no App is configured: every call fails with a clear message. */
export class UnconfiguredGitHubApp implements GitHubApp {
  readonly configured = false;
  readonly slug = "";
  readonly gitBaseUrl = "https://github.com";
  getInstallation(): Promise<GitHubInstallation> {
    return Promise.reject(new GitHubNotConfigured());
  }
  listInstallationRepositories(): Promise<GitHubRepository[]> {
    return Promise.reject(new GitHubNotConfigured());
  }
  listInstallations(): Promise<GitHubInstallation[]> {
    return Promise.reject(new GitHubNotConfigured());
  }
  deleteBranch(): Promise<void> {
    return Promise.reject(new GitHubNotConfigured());
  }
  createPullRequest(): Promise<PullRequest> {
    return Promise.reject(new GitHubNotConfigured());
  }
  pullRequestFiles(): Promise<PullRequestFile[]> {
    return Promise.reject(new GitHubNotConfigured());
  }
  checkRuns(): Promise<CheckRun[]> {
    return Promise.reject(new GitHubNotConfigured());
  }
  createIssueComment(): Promise<{ id: number }> {
    return Promise.reject(new GitHubNotConfigured());
  }
  createReview(): Promise<{ id: number }> {
    return Promise.reject(new GitHubNotConfigured());
  }
  setCommitStatus(): Promise<void> {
    return Promise.reject(new GitHubNotConfigured());
  }
  getPullRequest(): Promise<PullRequestState> {
    return Promise.reject(new GitHubNotConfigured());
  }
  listPullRequestCommits(): Promise<PullRequestCommit[]> {
    return Promise.reject(new GitHubNotConfigured());
  }
  commitFiles(): Promise<string> {
    return Promise.reject(new GitHubNotConfigured());
  }
  closePullRequest(): Promise<void> {
    return Promise.reject(new GitHubNotConfigured());
  }
  mergePullRequest(): Promise<{ sha: string }> {
    return Promise.reject(new GitHubNotConfigured());
  }
  listRootFiles(): Promise<string[]> {
    return Promise.reject(new GitHubNotConfigured());
  }
  listDirectory(): Promise<string[]> {
    return Promise.reject(new GitHubNotConfigured());
  }
  readFile(): Promise<string | null> {
    return Promise.reject(new GitHubNotConfigured());
  }
  workflowArtifacts(): Promise<WorkflowArtifact[]> {
    return Promise.reject(new GitHubNotConfigured());
  }
  repoToken(): Promise<RepoToken> {
    return Promise.reject(new GitHubNotConfigured());
  }
}

export class GitHubApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The real App: REST over fetch, authenticated with a short-lived RS256 App JWT. */
export class GitHubAppClient implements GitHubApp {
  readonly configured = true;
  private key?: CryptoKey;

  constructor(
    private readonly opts: {
      appId: string;
      slug: string;
      privateKeyPem: string;
      apiUrl?: string;
      gitBaseUrl?: string;
    },
  ) {}

  get slug() {
    return this.opts.slug;
  }
  get gitBaseUrl() {
    return this.opts.gitBaseUrl ?? "https://github.com";
  }
  private get apiUrl() {
    return this.opts.apiUrl ?? "https://api.github.com";
  }

  private async appJwt(): Promise<string> {
    if (!this.key) {
      // GitHub hands out PKCS#1 ("BEGIN RSA PRIVATE KEY"); normalise to PKCS#8 for jose.
      const pem = this.opts.privateKeyPem.includes("BEGIN RSA PRIVATE KEY")
        ? (createPrivateKey(this.opts.privateKeyPem).export({
            type: "pkcs8",
            format: "pem",
          }) as string)
        : this.opts.privateKeyPem;
      this.key = await importPKCS8(pem, "RS256");
    }
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({})
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(this.opts.appId)
      .setIssuedAt(now - 60) // GitHub allows for clock drift this way
      .setExpirationTime(now + 9 * 60)
      .sign(this.key);
  }

  private async request<T>(
    path: string,
    init: { method?: string; token?: string; body?: unknown } = {},
  ) {
    const res = await fetch(this.apiUrl + path, {
      method: init.method ?? "GET",
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "aiem-platform",
        authorization: `Bearer ${init.token ?? (await this.appJwt())}`,
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as T & {
      message?: string;
      errors?: ({ message?: string; code?: string; field?: string } | string)[];
    };
    if (!res.ok) {
      // A 422's real reason is in `errors` (e.g. "No commits between main and ai/x").
      const details = (data.errors ?? [])
        .map((e) =>
          typeof e === "string" ? e : (e.message ?? [e.field, e.code].filter(Boolean).join(" ")),
        )
        .filter(Boolean);
      throw new GitHubApiError(
        res.status,
        `GitHub ${res.status}: ${data.message ?? res.statusText}${
          details.length ? ` (${details.join("; ")})` : ""
        }`,
      );
    }
    return data;
  }

  async getInstallation(installationId: number): Promise<GitHubInstallation> {
    const i = await this.request<{
      id: number;
      account: { login: string; type: string };
      suspended_at: string | null;
    }>(`/app/installations/${installationId}`);
    return {
      id: i.id,
      accountLogin: i.account.login,
      accountType: i.account.type,
      suspended: i.suspended_at !== null,
    };
  }

  async listInstallations(): Promise<GitHubInstallation[]> {
    const list = await this.request<
      { id: number; account: { login: string; type: string }; suspended_at: string | null }[]
    >("/app/installations?per_page=100");
    return list.map((i) => ({
      id: i.id,
      accountLogin: i.account.login,
      accountType: i.account.type,
      suspended: i.suspended_at !== null,
    }));
  }

  async createPullRequest(
    installationId: number,
    repositoryId: number,
    fullName: string,
    pr: PullRequestInput,
  ): Promise<PullRequest> {
    if (!pr.head.startsWith("ai/")) throw new Error("pull requests come only from ai/ branches");
    // GitHub reads both branches to open a pull request; without contents: read it refuses
    // with "422 Validation Failed (not all refs are readable)".
    const { token } = await this.repoToken(installationId, repositoryId, {
      pull_requests: "write",
      contents: "read",
      metadata: "read",
    });
    const open = () =>
      this.request<{ number: number; html_url: string }>(`/repos/${fullName}/pulls`, {
        method: "POST",
        token,
        body: {
          title: pr.title,
          head: pr.head,
          base: pr.base,
          body: pr.body,
          maintainer_can_modify: false,
        },
      });
    // A branch created a moment ago can be refused (422) until GitHub has caught up with it,
    // so try twice more before giving up. Other errors are not retried.
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await open();
        return { number: res.number, url: res.html_url };
      } catch (err) {
        if (!(err instanceof GitHubApiError) || err.status !== 422 || attempt >= 3) throw err;
        await new Promise((r) => setTimeout(r, attempt * 1500));
      }
    }
  }

  async pullRequestFiles(repo: RepoRef, number: number): Promise<PullRequestFile[]> {
    const { token } = await this.repoToken(repo.installationId, repo.repositoryId, {
      pull_requests: "read",
      contents: "read",
      metadata: "read",
    });
    const files: PullRequestFile[] = [];
    for (let page = 1; page <= 30; page++) {
      const batch = await this.request<
        { filename: string; status: string; additions: number; deletions: number; patch?: string }[]
      >(`/repos/${repo.fullName}/pulls/${number}/files?per_page=100&page=${page}`, { token });
      files.push(
        ...batch.map((f) => ({
          path: f.filename,
          status: f.status,
          additions: f.additions,
          deletions: f.deletions,
          patch: f.patch,
        })),
      );
      if (batch.length < 100) break;
    }
    return files;
  }

  async checkRuns(repo: RepoRef, sha: string): Promise<CheckRun[]> {
    const { token } = await this.repoToken(repo.installationId, repo.repositoryId, {
      checks: "read",
      metadata: "read",
    });
    const res = await this.request<{
      check_runs: {
        name: string;
        status: string;
        conclusion: string | null;
        details_url: string | null;
        app: { slug: string } | null;
      }[];
    }>(`/repos/${repo.fullName}/commits/${sha}/check-runs?per_page=100&filter=latest`, { token });
    return res.check_runs.map((c) => ({
      name: c.name,
      status: c.status,
      conclusion: c.conclusion,
      detailsUrl: c.details_url,
      app: c.app?.slug ?? null,
    }));
  }

  async createReview(repo: RepoRef, number: number, review: ReviewInput) {
    // A review is pinned to a commit of the pull request, which GitHub must be able to read.
    const { token } = await this.repoToken(repo.installationId, repo.repositoryId, {
      pull_requests: "write",
      contents: "read",
      metadata: "read",
    });
    const res = await this.request<{ id: number }>(
      `/repos/${repo.fullName}/pulls/${number}/reviews`,
      {
        method: "POST",
        token,
        body: {
          commit_id: review.commitId,
          body: review.body,
          event: "COMMENT",
          comments: review.comments.map((c) => ({
            path: c.path,
            line: c.line,
            side: "RIGHT",
            body: c.body,
          })),
        },
      },
    );
    return { id: res.id };
  }

  async createIssueComment(repo: RepoRef, number: number, body: string) {
    const { token } = await this.repoToken(repo.installationId, repo.repositoryId, {
      pull_requests: "write",
      metadata: "read",
    });
    const res = await this.request<{ id: number }>(
      `/repos/${repo.fullName}/issues/${number}/comments`,
      { method: "POST", token, body: { body } },
    );
    return { id: res.id };
  }

  async setCommitStatus(
    repo: RepoRef,
    sha: string,
    status: { state: CommitState; context: string; description: string; targetUrl?: string },
  ) {
    const { token } = await this.repoToken(repo.installationId, repo.repositoryId, {
      statuses: "write",
      metadata: "read",
    });
    await this.request(`/repos/${repo.fullName}/statuses/${sha}`, {
      method: "POST",
      token,
      body: {
        state: status.state,
        context: status.context,
        description: status.description.slice(0, 140),
        ...(status.targetUrl ? { target_url: status.targetUrl } : {}),
      },
    });
  }

  async listPullRequestCommits(repo: RepoRef, number: number): Promise<PullRequestCommit[]> {
    const { token } = await this.repoToken(repo.installationId, repo.repositoryId, {
      pull_requests: "read",
      metadata: "read",
    });
    const rows = await this.request<
      {
        sha: string;
        commit: { message: string; author: { name: string; date: string } | null };
        author: { login: string } | null;
      }[]
    >(`/repos/${repo.fullName}/pulls/${number}/commits?per_page=100`, { token });
    return rows.map((c) => ({
      sha: c.sha,
      message: c.commit.message,
      author: c.author?.login ?? c.commit.author?.name ?? "",
      date: c.commit.author?.date ?? "",
    }));
  }

  async getPullRequest(repo: RepoRef, number: number): Promise<PullRequestState> {
    const { token } = await this.repoToken(repo.installationId, repo.repositoryId, {
      pull_requests: "read",
      metadata: "read",
    });
    const pr = await this.request<{
      state: "open" | "closed";
      merged: boolean;
      head: { sha: string; ref: string };
      base: { ref: string };
    }>(`/repos/${repo.fullName}/pulls/${number}`, { token });
    return {
      state: pr.state,
      merged: pr.merged,
      headSha: pr.head.sha,
      headRef: pr.head.ref,
      baseRef: pr.base.ref,
    };
  }

  async mergePullRequest(repo: RepoRef, number: number, merge: MergeInput) {
    const { token } = await this.repoToken(repo.installationId, repo.repositoryId, {
      contents: "write",
      pull_requests: "write",
      metadata: "read",
    });
    const res = await this.request<{ sha: string; merged: boolean }>(
      `/repos/${repo.fullName}/pulls/${number}/merge`,
      {
        method: "PUT",
        token,
        body: {
          sha: merge.sha,
          merge_method: merge.method,
          commit_title: merge.title,
          commit_message: merge.message,
        },
      },
    );
    return { sha: res.sha };
  }

  async commitFiles(
    repo: RepoRef,
    branch: string,
    base: string,
    files: Record<string, string>,
    message: string,
  ): Promise<string> {
    if (!branch.startsWith("ai/")) throw new Error("only ai/ branches can be written");
    const touchesWorkflows = Object.keys(files).some((f) => f.startsWith(".github/workflows/"));
    const { token } = await this.repoToken(repo.installationId, repo.repositoryId, {
      contents: "write",
      metadata: "read",
      ...(touchesWorkflows ? { workflows: "write" as const } : {}),
    });
    const r = `/repos/${repo.fullName}/git`;
    const ref = await this.request<{ object: { sha: string } }>(
      `${r}/ref/heads/${encodeURIComponent(base)}`,
      { token },
    );
    const parent = await this.request<{ tree: { sha: string } }>(`${r}/commits/${ref.object.sha}`, {
      token,
    });
    const tree = await this.request<{ sha: string }>(`${r}/trees`, {
      method: "POST",
      token,
      body: {
        base_tree: parent.tree.sha,
        tree: Object.entries(files).map(([path, content]) => ({
          path,
          mode: "100644",
          type: "blob",
          content,
        })),
      },
    });
    const commit = await this.request<{ sha: string }>(`${r}/commits`, {
      method: "POST",
      token,
      body: { message, tree: tree.sha, parents: [ref.object.sha] },
    });
    await this.request(`${r}/refs`, {
      method: "POST",
      token,
      body: { ref: `refs/heads/${branch}`, sha: commit.sha },
    });
    return commit.sha;
  }

  async closePullRequest(repo: RepoRef, number: number): Promise<void> {
    const { token } = await this.repoToken(repo.installationId, repo.repositoryId, {
      pull_requests: "write",
      metadata: "read",
    });
    await this.request(`/repos/${repo.fullName}/pulls/${number}`, {
      method: "PATCH",
      token,
      body: { state: "closed" },
    });
  }

  async deleteBranch(
    installationId: number,
    repositoryId: number,
    fullName: string,
    branch: string,
  ) {
    if (!branch.startsWith("ai/")) throw new Error("only ai/ branches can be deleted");
    const { token } = await this.repoToken(installationId, repositoryId, { contents: "write" });
    const res = await fetch(`${this.apiUrl}/repos/${fullName}/git/refs/heads/${branch}`, {
      method: "DELETE",
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "aiem-platform",
        authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok && res.status !== 422)
      throw new GitHubApiError(res.status, `GitHub ${res.status} deleting ${branch}`);
  }

  async listInstallationRepositories(installationId: number): Promise<GitHubRepository[]> {
    // A read-only token for this listing only.
    const { token } = await this.request<{ token: string }>(
      `/app/installations/${installationId}/access_tokens`,
      { method: "POST", body: { permissions: { metadata: "read" } } },
    );
    const repos: GitHubRepository[] = [];
    for (let page = 1; page <= 10; page++) {
      const r = await this.request<{
        repositories: { id: number; full_name: string; default_branch: string; private: boolean }[];
      }>(`/installation/repositories?per_page=100&page=${page}`, { token });
      repos.push(
        ...r.repositories.map((x) => ({
          id: x.id,
          fullName: x.full_name,
          defaultBranch: x.default_branch,
          private: x.private,
        })),
      );
      if (r.repositories.length < 100) break;
    }
    return repos;
  }

  async listRootFiles(repo: RepoRef, ref: string): Promise<string[]> {
    const { token } = await this.repoToken(repo.installationId, repo.repositoryId, {
      contents: "read",
      metadata: "read",
    });
    const rows = await this.request<{ name: string }[]>(
      `/repos/${repo.fullName}/contents/?ref=${encodeURIComponent(ref)}`,
      { token },
    );
    return Array.isArray(rows) ? rows.map((r) => r.name) : [];
  }

  async listDirectory(repo: RepoRef, ref: string, path: string): Promise<string[]> {
    const { token } = await this.repoToken(repo.installationId, repo.repositoryId, {
      contents: "read",
      metadata: "read",
    });
    try {
      const rows = await this.request<{ name: string }[]>(
        `/repos/${repo.fullName}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`,
        { token },
      );
      return Array.isArray(rows) ? rows.map((r) => r.name) : [];
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 404) return [];
      throw err;
    }
  }

  async readFile(repo: RepoRef, ref: string, path: string): Promise<string | null> {
    const { token } = await this.repoToken(repo.installationId, repo.repositoryId, {
      contents: "read",
      metadata: "read",
    });
    try {
      const file = await this.request<{ type?: string; encoding?: string; content?: string }>(
        `/repos/${repo.fullName}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`,
        { token },
      );
      if (file.type !== "file" || file.encoding !== "base64" || file.content === undefined) {
        return null;
      }
      return Buffer.from(file.content, "base64").toString("utf8");
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 404) return null;
      throw err;
    }
  }

  async workflowArtifacts(repo: RepoRef, sha: string): Promise<WorkflowArtifact[]> {
    const { token } = await this.repoToken(repo.installationId, repo.repositoryId, {
      actions: "read",
      metadata: "read",
    });
    const runs = await this.request<{
      workflow_runs: { id: number; name: string | null; html_url: string }[];
    }>(`/repos/${repo.fullName}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=20`, {
      token,
    });
    const out: WorkflowArtifact[] = [];
    for (const run of runs.workflow_runs) {
      const res = await this.request<{
        artifacts: {
          name: string;
          size_in_bytes: number;
          expired: boolean;
          expires_at: string | null;
          digest?: string | null;
        }[];
      }>(`/repos/${repo.fullName}/actions/runs/${run.id}/artifacts?per_page=100`, { token });
      for (const a of res.artifacts) {
        out.push({
          name: a.name,
          sizeBytes: a.size_in_bytes,
          expired: a.expired,
          expiresAt: a.expires_at,
          digest: a.digest ?? null,
          runUrl: run.html_url,
          workflowName: run.name ?? "",
        });
      }
    }
    return out;
  }

  async repoToken(installationId: number, repositoryId: number, permissions: RepoPermissions) {
    const t = await this.request<{ token: string; expires_at: string }>(
      `/app/installations/${installationId}/access_tokens`,
      { method: "POST", body: { repository_ids: [repositoryId], permissions } },
    );
    return { token: t.token, expiresAt: new Date(t.expires_at) };
  }
}

/** A repository path for the contents API: each segment encoded, slashes kept. */
function encodePath(path: string) {
  return path.split("/").map(encodeURIComponent).join("/");
}
