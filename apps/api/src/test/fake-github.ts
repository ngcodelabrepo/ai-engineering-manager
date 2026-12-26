import { execFileSync, spawn } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHubApiError } from "../github/app-client.js";
import type {
  CheckRun,
  CommitState,
  GitHubApp,
  GitHubInstallation,
  GitHubRepository,
  MergeInput,
  PullRequestCommit,
  PullRequestState,
  PullRequest,
  PullRequestFile,
  PullRequestInput,
  RepoRef,
  ReviewInput,
  RepoPermissions,
  RepoToken,
  WorkflowArtifact,
} from "../github/app-client.js";

export const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_TERMINAL_PROMPT: "0",
  GIT_CONFIG_NOSYSTEM: "1",
  HOME: tmpdir(),
};

export function git(args: string[], cwd?: string): string {
  return execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8", stdio: "pipe" });
}

/**
 * Stand-in for GitHub: an App with one installation and real git repositories behind
 * `git http-backend`, which accepts only installation tokens this fake issued for that repo.
 */
export class FakeGitHub implements GitHubApp {
  readonly configured = true;
  readonly slug = "aiem-test";
  gitBaseUrl = "";
  readonly root = mkdtempSync(join(tmpdir(), "aiem-fake-github-"));
  readonly installations = new Map<number, GitHubInstallation & { repos: GitHubRepository[] }>();
  /** Every installation token request, to check scoping. */
  readonly tokenRequests: {
    installationId: number;
    repositoryId: number;
    permissions: RepoPermissions;
  }[] = [];
  /** Pull requests opened, per repository. */
  readonly pulls: Array<
    PullRequestInput &
      PullRequest & { fullName: string; headSha: string; merged?: boolean; closed?: boolean }
  > = [];
  /** CI check runs per commit SHA (tests set them). */
  readonly checks = new Map<string, CheckRun[]>();
  /** Reviews and commit statuses posted by the platform. */
  readonly reviews: Array<ReviewInput & { number: number }> = [];
  /** MD-2: plain pull request comments. */
  readonly comments: Array<{ number: number; body: string }> = [];
  readonly statuses: Array<{
    sha: string;
    state: CommitState;
    context: string;
    description: string;
  }> = [];
  /** Branch protection per "owner/repo:branch" (what GitHub enforces on merges). */
  readonly protection = new Map<
    string,
    { requiredStatusChecks: string[]; requiredApprovingReviews: number }
  >();
  /** Every merge attempt, allowed or refused. */
  readonly mergeAttempts: Array<{ number: number; sha: string; method: string; result: string }> =
    [];
  /** Simulates GitHub refusing to open pull requests (the message it gives). */
  failPullRequests: string | null = null;
  /** MD-3: GitHub Actions artifacts per commit SHA (tests set them). */
  readonly artifacts = new Map<string, WorkflowArtifact[]>();
  /** MD-3: simulates an installation that has not granted actions: read. */
  actionsForbidden = false;
  /** Simulates an installation that has not granted statuses: write. */
  statusesForbidden = false;
  /** Requests that reached the git server: "METHOD path". */
  readonly gitRequests: string[] = [];
  private readonly tokens = new Map<string, { repo: string; write: boolean }>();
  private server?: Server;

  /** Adds an installation with bare repositories; `files` seed main (default: an empty commit). */
  addInstallation(
    id: number,
    account: string,
    repos: {
      id: number;
      name: string;
      files?: Record<string, string>;
      /**
       * MD-6: seed from a folder of this repository instead: exactly the files git tracks there,
       * byte for byte (icons and other binaries too) and with their executable bits.
       */
      fromDir?: string;
    }[],
  ) {
    const list: GitHubRepository[] = [];
    for (const r of repos) {
      const fullName = `${account}/${r.name}`;
      const bare = this.barePath(fullName);
      git(["init", "--bare", "-q", "-b", "main", bare]);
      const work = mkdtempSync(join(tmpdir(), "aiem-seed-"));
      git(["init", "-q", "-b", "main", work]);
      for (const [path, content] of Object.entries(r.files ?? {})) {
        mkdirSync(join(work, path, ".."), { recursive: true });
        writeFileSync(join(work, path), content);
      }
      if (r.fromDir) copyTrackedFiles(r.fromDir, work);
      git(["add", "-A"], work);
      git(["commit", "-q", "--allow-empty", "-m", "Initial commit"], work);
      git(["push", "-q", bare, "main"], work);
      rmSync(work, { recursive: true, force: true });
      list.push({ id: r.id, fullName, defaultBranch: "main", private: true });
    }
    this.installations.set(id, {
      id,
      accountLogin: account,
      accountType: "Organization",
      suspended: false,
      repos: list,
    });
  }

  barePath(fullName: string) {
    return join(this.root, `${fullName}.git`);
  }

  /** Commits files straight to a branch of the "GitHub" repository (test setup only). */
  commit(
    fullName: string,
    branch: string,
    files: Record<string, string>,
    message = "Update",
  ): string {
    const work = mkdtempSync(join(tmpdir(), "aiem-commit-"));
    try {
      git(["clone", "-q", this.barePath(fullName), work]);
      const exists = this.ref(fullName, `refs/heads/${branch}`);
      git(["checkout", "-q", "-B", branch, exists ? `origin/${branch}` : "origin/main"], work);
      for (const [path, content] of Object.entries(files)) {
        mkdirSync(join(work, path, ".."), { recursive: true });
        writeFileSync(join(work, path), content);
      }
      git(["add", "-A"], work);
      git(["commit", "-q", "-m", message], work);
      git(["push", "-q", "origin", `HEAD:refs/heads/${branch}`], work);
      return git(["rev-parse", "HEAD"], work).trim();
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }

  /** A ref in the "GitHub" repository, or null. */
  ref(fullName: string, ref: string): string | null {
    try {
      return git(["--git-dir", this.barePath(fullName), "rev-parse", "--verify", "-q", ref]).trim();
    } catch {
      return null;
    }
  }

  /** Branch names in the "GitHub" repository. */
  branches(fullName: string): string[] {
    return git([
      "--git-dir",
      this.barePath(fullName),
      "for-each-ref",
      "--format=%(refname:short)",
      "refs/heads",
    ])
      .split("\n")
      .filter(Boolean);
  }

  async getInstallation(id: number): Promise<GitHubInstallation> {
    const i = this.installations.get(id);
    if (!i) throw new Error("GitHub 404: Not Found");
    return {
      id: i.id,
      accountLogin: i.accountLogin,
      accountType: i.accountType,
      suspended: i.suspended,
    };
  }

  async listInstallations(): Promise<GitHubInstallation[]> {
    return [...this.installations.values()].map(({ repos: _repos, ...i }) => i);
  }

  async commitFiles(
    repo: RepoRef,
    branch: string,
    _base: string,
    files: Record<string, string>,
    message: string,
  ): Promise<string> {
    if (!branch.startsWith("ai/")) throw new Error("only ai/ branches can be written");
    const touchesWorkflows = Object.keys(files).some((f) => f.startsWith(".github/workflows/"));
    this.tokenRequests.push({
      installationId: repo.installationId,
      repositoryId: repo.repositoryId,
      permissions: {
        contents: "write",
        metadata: "read",
        ...(touchesWorkflows ? { workflows: "write" as const } : {}),
      },
    });
    return this.commit(repo.fullName, branch, files, message);
  }

  async closePullRequest(repo: RepoRef, number: number): Promise<void> {
    const pr = this.pulls.find((p) => p.number === number && p.fullName === repo.fullName);
    if (!pr) throw new GitHubApiError(404, "GitHub 404: Not Found");
    pr.closed = true;
  }

  async deleteBranch(
    _installationId: number,
    _repositoryId: number,
    fullName: string,
    branch: string,
  ) {
    if (!branch.startsWith("ai/")) throw new Error("only ai/ branches can be deleted");
    git(["--git-dir", this.barePath(fullName), "update-ref", "-d", `refs/heads/${branch}`]);
  }

  async createPullRequest(
    _installationId: number,
    _repositoryId: number,
    fullName: string,
    pr: PullRequestInput,
  ): Promise<PullRequest> {
    if (!pr.head.startsWith("ai/")) throw new Error("pull requests come only from ai/ branches");
    if (this.failPullRequests) {
      throw new GitHubApiError(422, `GitHub 422: ${this.failPullRequests}`);
    }
    const headSha = this.ref(fullName, `refs/heads/${pr.head}`);
    if (!headSha) throw new Error(`GitHub 422: head ${pr.head} does not exist`);
    const number = this.pulls.length + 1;
    const created = {
      ...pr,
      fullName,
      headSha,
      number,
      url: `https://github.com/${fullName}/pull/${number}`,
    };
    this.pulls.push(created);
    return { number, url: created.url };
  }

  async listDirectory(repo: RepoRef, ref: string, path: string): Promise<string[]> {
    try {
      return git([
        "--git-dir",
        this.barePath(repo.fullName),
        "ls-tree",
        "--name-only",
        `${ref}:${path}`,
      ])
        .split("\n")
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  async readFile(repo: RepoRef, ref: string, path: string): Promise<string | null> {
    try {
      return git(["--git-dir", this.barePath(repo.fullName), "show", `${ref}:${path}`]);
    } catch {
      return null;
    }
  }

  async workflowArtifacts(_repo: RepoRef, sha: string): Promise<WorkflowArtifact[]> {
    if (this.actionsForbidden) {
      throw new GitHubApiError(403, "GitHub 403: Resource not accessible by integration");
    }
    return this.artifacts.get(sha) ?? [];
  }

  async listRootFiles(repo: RepoRef, ref: string): Promise<string[]> {
    this.tokenRequests.push({
      installationId: repo.installationId,
      repositoryId: repo.repositoryId,
      permissions: { contents: "read", metadata: "read" },
    });
    return git(["--git-dir", this.barePath(repo.fullName), "ls-tree", "--name-only", ref])
      .split("\n")
      .filter(Boolean);
  }

  async pullRequestFiles(repo: RepoRef, number: number): Promise<PullRequestFile[]> {
    const pr = this.pulls.find((p) => p.number === number && p.fullName === repo.fullName);
    if (!pr) throw new Error("GitHub 404: pull request not found");
    const bare = this.barePath(repo.fullName);
    const names = git([
      "--git-dir",
      bare,
      "diff",
      "--name-status",
      `refs/heads/${pr.base}...${pr.headSha}`,
    ])
      .trim()
      .split("\n")
      .filter(Boolean);
    return names.map((line) => {
      const [code, path] = line.split("\t") as [string, string];
      const patch = git([
        "--git-dir",
        bare,
        "diff",
        `refs/heads/${pr.base}...${pr.headSha}`,
        "--",
        path,
      ]);
      return {
        path,
        status: code === "A" ? "added" : code === "D" ? "removed" : "modified",
        additions: (patch.match(/^\+[^+]/gm) ?? []).length,
        deletions: (patch.match(/^-[^-]/gm) ?? []).length,
        patch: patch.slice(patch.indexOf("@@")),
      };
    });
  }

  async checkRuns(_repo: RepoRef, sha: string): Promise<CheckRun[]> {
    return this.checks.get(sha) ?? [];
  }

  async createIssueComment(_repo: RepoRef, number: number, body: string) {
    this.comments.push({ number, body });
    return { id: this.comments.length };
  }

  async createReview(_repo: RepoRef, number: number, review: ReviewInput) {
    this.reviews.push({ ...review, number });
    return { id: this.reviews.length };
  }

  async setCommitStatus(
    _repo: RepoRef,
    sha: string,
    status: { state: CommitState; context: string; description: string },
  ) {
    if (this.statusesForbidden)
      throw new Error("GitHub 403: Resource not accessible by integration");
    this.statuses.push({ sha, ...status });
  }

  /** Protects a branch like a GitHub ruleset would (test setup). */
  protect(
    fullName: string,
    branch: string,
    rules: { requiredStatusChecks?: string[]; requiredApprovingReviews?: number },
  ) {
    this.protection.set(`${fullName}:${branch}`, {
      requiredStatusChecks: rules.requiredStatusChecks ?? [],
      requiredApprovingReviews: rules.requiredApprovingReviews ?? 0,
    });
  }

  async getPullRequest(repo: RepoRef, number: number): Promise<PullRequestState> {
    const pr = this.pulls.find((p) => p.number === number && p.fullName === repo.fullName);
    if (!pr) throw new Error("GitHub 404: Not Found");
    return {
      state: pr.merged || pr.closed ? "closed" : "open",
      merged: Boolean(pr.merged),
      headSha: this.ref(repo.fullName, `refs/heads/${pr.head}`) ?? pr.headSha,
      headRef: pr.head,
      baseRef: pr.base,
    };
  }

  async listPullRequestCommits(repo: RepoRef, number: number): Promise<PullRequestCommit[]> {
    const pr = this.pulls.find((p) => p.number === number && p.fullName === repo.fullName);
    if (!pr) throw new GitHubApiError(404, "GitHub 404: Not Found");
    const head = this.ref(repo.fullName, `refs/heads/${pr.head}`) ?? pr.headSha;
    const out = git([
      "--git-dir",
      this.barePath(repo.fullName),
      "log",
      "--reverse",
      "--format=%H%x1f%B%x1f%an%x1f%aI%x1e",
      `refs/heads/${pr.base}..${head}`,
    ]);
    return out
      .split("\x1e")
      .map((r) => r.trim())
      .filter(Boolean)
      .map((r) => {
        const [sha, message, author, date] = r.split("\x1f");
        return { sha: sha!, message: message!.trim(), author: author!, date: date! };
      });
  }

  /** GitHub's merge rules: open PR, head still at `sha`, branch protection satisfied. */
  async mergePullRequest(repo: RepoRef, number: number, m: MergeInput): Promise<{ sha: string }> {
    const pr = this.pulls.find((p) => p.number === number && p.fullName === repo.fullName);
    const refuse = (status: number, message: string): never => {
      this.mergeAttempts.push({
        number,
        sha: m.sha,
        method: m.method,
        result: `${status} ${message}`,
      });
      throw new GitHubApiError(status, `GitHub ${status}: ${message}`);
    };
    if (!pr) return refuse(404, "Not Found");
    if (pr.merged) return refuse(405, "Pull Request is not mergeable");
    const head = this.ref(repo.fullName, `refs/heads/${pr.head}`);
    if (head !== m.sha)
      return refuse(409, "Head branch was modified. Review and try the merge again.");
    const rules = this.protection.get(`${repo.fullName}:${pr.base}`);
    if (rules) {
      const passed = new Set([
        ...(this.checks.get(m.sha) ?? [])
          .filter((c) => c.conclusion === "success")
          .map((c) => c.name),
        ...this.latestStatuses(m.sha)
          .filter((st) => st.state === "success")
          .map((st) => st.context),
      ]);
      const missing = rules.requiredStatusChecks.filter((c) => !passed.has(c));
      if (missing.length) {
        return refuse(
          405,
          `Repository rule violations found: required status check "${missing[0]}" is expected.`,
        );
      }
      if (rules.requiredApprovingReviews > 0) {
        return refuse(
          405,
          `At least ${rules.requiredApprovingReviews} approving review is required by reviewers with write access.`,
        );
      }
    }
    const work = mkdtempSync(join(tmpdir(), "aiem-merge-"));
    try {
      git(["clone", "-q", "--branch", pr.base, this.barePath(repo.fullName), work]);
      git(["fetch", "-q", "origin", pr.head], work);
      git(["merge", "-q", "--squash", "FETCH_HEAD"], work);
      git(["commit", "-q", "-m", `${m.title}\n\n${m.message}`], work);
      git(["push", "-q", "origin", pr.base], work);
      const sha = git(["rev-parse", "HEAD"], work).trim();
      pr.merged = true;
      this.mergeAttempts.push({ number, sha: m.sha, method: m.method, result: "merged" });
      return { sha };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }

  private latestStatuses(sha: string) {
    const latest = new Map<string, { state: string; context: string }>();
    for (const st of this.statuses.filter((x) => x.sha === sha)) latest.set(st.context, st);
    return [...latest.values()];
  }

  async listInstallationRepositories(id: number): Promise<GitHubRepository[]> {
    return this.installations.get(id)?.repos ?? [];
  }

  async repoToken(
    installationId: number,
    repositoryId: number,
    permissions: RepoPermissions,
  ): Promise<RepoToken> {
    this.tokenRequests.push({ installationId, repositoryId, permissions });
    const repo = this.installations.get(installationId)?.repos.find((r) => r.id === repositoryId);
    if (!repo) throw new Error("GitHub 422: repository not in installation");
    const token = `ghs_fake_${this.tokenRequests.length}_${Math.random().toString(36).slice(2)}`;
    this.tokens.set(token, { repo: repo.fullName, write: permissions.contents === "write" });
    return { token, expiresAt: new Date(Date.now() + 60 * 60 * 1000) };
  }

  /** Starts the git HTTP server (git http-backend) and sets gitBaseUrl. */
  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      this.gitRequests.push(`${req.method} ${url.pathname}`);
      const auth = Buffer.from((req.headers.authorization ?? "").replace(/^Basic /, ""), "base64")
        .toString("utf8")
        .split(":");
      const grant = this.tokens.get(auth[1] ?? "");
      const repo = /^\/(.+?)\.git\//.exec(url.pathname)?.[1];
      const isPush =
        url.pathname.endsWith("/git-receive-pack") ||
        url.searchParams.get("service") === "git-receive-pack";
      if (
        auth[0] !== "x-access-token" ||
        !grant ||
        grant.repo !== repo ||
        (isPush && !grant.write)
      ) {
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="fake github"' }).end();
        return;
      }
      const cgi = spawn("git", ["http-backend"], {
        env: {
          ...GIT_ENV,
          GIT_PROJECT_ROOT: this.root,
          GIT_HTTP_EXPORT_ALL: "1",
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          REQUEST_METHOD: req.method ?? "GET",
          CONTENT_TYPE: req.headers["content-type"] ?? "",
          REMOTE_USER: "x-access-token",
          REMOTE_ADDR: "127.0.0.1",
          HTTP_CONTENT_ENCODING: String(req.headers["content-encoding"] ?? ""),
          GIT_PROTOCOL: String(req.headers["git-protocol"] ?? ""),
        },
      });
      req.pipe(cgi.stdin);
      const out: Buffer[] = [];
      cgi.stdout.on("data", (c: Buffer) => out.push(c));
      cgi.on("close", () => {
        const all = Buffer.concat(out);
        const split = all.indexOf("\r\n\r\n");
        const head = all.subarray(0, split).toString("latin1");
        let status = 200;
        const headers: Record<string, string> = {};
        for (const line of head.split("\r\n")) {
          const i = line.indexOf(":");
          const k = line.slice(0, i).trim();
          const v = line.slice(i + 1).trim();
          if (k.toLowerCase() === "status") status = parseInt(v, 10);
          else if (k) headers[k] = v;
        }
        res.writeHead(status, headers).end(all.subarray(split + 4));
      });
    });
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", r));
    const { port } = this.server.address() as AddressInfo;
    this.gitBaseUrl = `http://127.0.0.1:${port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
    rmSync(this.root, { recursive: true, force: true });
  }
}

/** Copies the files git tracks under `dir` into `dest`, keeping their bytes and executable bits. */
function copyTrackedFiles(dir: string, dest: string) {
  const listing = git(["ls-files", "-s", "-z", "--full-name", "--", "."], dir);
  const prefix = git(["rev-parse", "--show-prefix"], dir).trim();
  for (const entry of listing.split("\0").filter(Boolean)) {
    // "<mode> <object> <stage>\t<path>"
    const [meta, path] = entry.split("\t") as [string, string];
    const rel = path.slice(prefix.length);
    mkdirSync(join(dest, rel, ".."), { recursive: true });
    copyFileSync(join(dir, rel), join(dest, rel));
    if (meta.startsWith("100755")) chmodSync(join(dest, rel), 0o755);
  }
}
