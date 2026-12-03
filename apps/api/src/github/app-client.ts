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
    "contents" | "pull_requests" | "issues" | "checks" | "statuses" | "metadata",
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
  /** Deletes an ai/ branch (cleanup after merge or abandon). Refuses anything else. */
  deleteBranch(
    installationId: number,
    repositoryId: number,
    fullName: string,
    branch: string,
  ): Promise<void>;
  listInstallationRepositories(installationId: number): Promise<GitHubRepository[]>;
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
    const data = (await res.json().catch(() => ({}))) as T & { message?: string };
    if (!res.ok)
      throw new GitHubApiError(
        res.status,
        `GitHub ${res.status}: ${data.message ?? res.statusText}`,
      );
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
    const { token } = await this.repoToken(installationId, repositoryId, {
      pull_requests: "write",
      metadata: "read",
    });
    const res = await this.request<{ number: number; html_url: string }>(
      `/repos/${fullName}/pulls`,
      {
        method: "POST",
        token,
        body: {
          title: pr.title,
          head: pr.head,
          base: pr.base,
          body: pr.body,
          maintainer_can_modify: false,
        },
      },
    );
    return { number: res.number, url: res.html_url };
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

  async repoToken(installationId: number, repositoryId: number, permissions: RepoPermissions) {
    const t = await this.request<{ token: string; expires_at: string }>(
      `/app/installations/${installationId}/access_tokens`,
      { method: "POST", body: { repository_ids: [repositoryId], permissions } },
    );
    return { token: t.token, expiresAt: new Date(t.expires_at) };
  }
}
