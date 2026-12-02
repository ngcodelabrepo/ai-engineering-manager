import { SignJWT, jwtVerify } from "jose";

/** Nest injection token for the GitHubTokens signer. */
export const GITHUB_TOKENS = Symbol("GITHUB_TOKENS");

/** Only branches under this prefix may be pushed through the git proxy. */
export const AI_REF_PREFIX = "refs/heads/ai/";

/**
 * What a git-proxy token allows: one project's linked repository, read or push, and for push
 * only refs under `pushPrefix` (always inside refs/heads/ai/).
 */
export interface GitGrant {
  orgId: string;
  projectId: string;
  mode: "read" | "push";
  pushPrefix: string;
  /** Agent run or user that the token was minted for (audit trail). */
  subject: string;
}

const GIT_ISSUER = "aiem-git-proxy";
const STATE_ISSUER = "aiem-github-install";

/**
 * Short-lived HS256 tokens the platform signs itself: git-proxy credentials, and the `state`
 * that ties a GitHub App installation back to the organisation that started it.
 */
export class GitHubTokens {
  private readonly key: Uint8Array;

  constructor(secret: string) {
    if (secret.length < 32)
      throw new Error("GIT_PROXY_TOKEN_SECRET must be at least 32 characters");
    this.key = new TextEncoder().encode(secret);
  }

  mintGit(grant: GitGrant, ttlSeconds = 60 * 60): Promise<string> {
    if (!grant.pushPrefix.startsWith(AI_REF_PREFIX)) {
      throw new Error(`push prefix must be under ${AI_REF_PREFIX}`);
    }
    return new SignJWT({
      org: grant.orgId,
      prj: grant.projectId,
      mode: grant.mode,
      pfx: grant.pushPrefix,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(GIT_ISSUER)
      .setSubject(grant.subject)
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + ttlSeconds)
      .sign(this.key);
  }

  async verifyGit(token: string): Promise<GitGrant> {
    const { payload: p } = await jwtVerify(token, this.key, {
      issuer: GIT_ISSUER,
      algorithms: ["HS256"],
    });
    if (
      typeof p.org !== "string" ||
      typeof p.prj !== "string" ||
      (p.mode !== "read" && p.mode !== "push") ||
      typeof p.pfx !== "string" ||
      !p.pfx.startsWith(AI_REF_PREFIX) ||
      typeof p.sub !== "string"
    ) {
      throw new Error("malformed git token");
    }
    return { orgId: p.org, projectId: p.prj, mode: p.mode, pushPrefix: p.pfx, subject: p.sub };
  }

  mintInstallState(orgId: string, userId: string): Promise<string> {
    return new SignJWT({ org: orgId })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(STATE_ISSUER)
      .setSubject(userId)
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + 60 * 60)
      .sign(this.key);
  }

  async verifyInstallState(state: string): Promise<{ orgId: string; userId: string }> {
    const { payload: p } = await jwtVerify(state, this.key, {
      issuer: STATE_ISSUER,
      algorithms: ["HS256"],
    });
    if (typeof p.org !== "string" || typeof p.sub !== "string") throw new Error("malformed state");
    return { orgId: p.org, userId: p.sub };
  }
}
