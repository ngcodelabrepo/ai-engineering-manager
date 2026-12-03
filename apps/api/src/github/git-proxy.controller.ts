import { All, Controller, Inject, Logger, Param, Req, Res } from "@nestjs/common";
import type { HttpRequest as Request, HttpResponse as Response } from "./http-types.js";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { gunzipSync } from "node:zlib";
import { Public } from "../identity/decorators.js";
import { GITHUB_TOKENS, type GitGrant, type GitHubTokens } from "./github-tokens.js";
import { GitHubService } from "./github.service.js";
import { parseReceivePackCommands, refusal, rejectionResponse } from "./pkt-line.js";

const MAX_PUSH_BYTES = 200 * 1024 * 1024;
const MAX_FETCH_REQUEST_BYTES = 20 * 1024 * 1024;
const FORWARD_HEADERS = ["content-type", "accept", "content-encoding", "git-protocol"];

/**
 * Git smart-HTTP proxy (plan doc: agents never hold GitHub credentials; only the platform
 * merges). Agents clone and push through here with a platform token; the proxy forwards to
 * GitHub with an installation token scoped to the one linked repository, and refuses any push
 * that would update a ref outside the token's ai/ prefix, before GitHub sees it.
 */
@Controller("git")
export class GitProxyController {
  private readonly log = new Logger("GitProxy");

  constructor(
    @Inject(GitHubService) private readonly github: GitHubService,
    @Inject(GITHUB_TOKENS) private readonly tokens: GitHubTokens,
  ) {}

  @Public()
  @All(":projectId/*path")
  async proxy(@Param("projectId") projectId: string, @Req() req: Request, @Res() res: Response) {
    const plain = (status: number, text: string) =>
      res.status(status).type("text/plain").send(`${text}\n`);

    const grant = await this.authenticate(req);
    if (!grant) {
      res.setHeader("WWW-Authenticate", 'Basic realm="aiem git proxy"');
      return plain(401, "authentication required");
    }
    if (grant.projectId !== projectId) return plain(403, "this token is for another project");

    const prefix = `/git/${projectId}/`;
    const at = req.path.indexOf(prefix);
    const rest = at >= 0 ? req.path.slice(at + prefix.length) : "";
    const service = typeof req.query.service === "string" ? req.query.service : "";
    const isInfo = req.method === "GET" && rest === "info/refs";
    const isUpload = req.method === "POST" && rest === "git-upload-pack";
    const isReceive = req.method === "POST" && rest === "git-receive-pack";
    if (isInfo && service !== "git-upload-pack" && service !== "git-receive-pack") {
      return plain(403, "only smart HTTP is supported");
    }
    if (!isInfo && !isUpload && !isReceive) return plain(404, "not found");
    const wantsPush = isReceive || (isInfo && service === "git-receive-pack");
    if (wantsPush && grant.mode !== "push") return plain(403, "this token is read-only");

    let body: Buffer | undefined;
    if (req.method === "POST") {
      body = await readBody(req, isReceive ? MAX_PUSH_BYTES : MAX_FETCH_REQUEST_BYTES).catch(
        () => undefined,
      );
      if (!body) return plain(413, "request too large");
    }

    if (isReceive) {
      let cmds;
      try {
        const raw = req.headers["content-encoding"] === "gzip" ? gunzipSync(body!) : body!;
        cmds = parseReceivePackCommands(raw);
      } catch {
        return plain(400, "malformed push request");
      }
      if (cmds.pushCert) return plain(403, "signed pushes are not supported");
      const reasons = new Map<string, string>();
      for (const u of cmds.updates) {
        const why = refusal(u, grant.pushPrefix);
        if (why) reasons.set(u.ref, why);
      }
      const refs = cmds.updates.map((u) => u.ref);
      if (reasons.size) {
        await this.github.recordPush(grant, refs, reasons);
        res.status(200);
        res.setHeader("Content-Type", "application/x-git-receive-pack-result");
        res.setHeader("Cache-Control", "no-cache");
        return res.end(rejectionResponse(cmds, reasons));
      }
      await this.github.recordPush(grant, refs, null);
    }

    const upstream = await this.github.upstreamFor(grant);
    if (!upstream) return plain(409, "this project has no usable linked repository");
    const query = isInfo ? `?service=${service}` : "";
    const url = `${upstream.gitBaseUrl.replace(/\/$/, "")}/${upstream.fullName}.git/${rest}${query}`;
    const headers: Record<string, string> = {
      authorization: `Basic ${Buffer.from(`x-access-token:${upstream.token}`).toString("base64")}`,
      "user-agent": `aiem-git-proxy ${req.get("user-agent") ?? ""}`.trim(),
    };
    for (const h of FORWARD_HEADERS) {
      const v = req.get(h);
      if (v) headers[h] = v;
    }
    let up: globalThis.Response;
    try {
      up = await fetch(url, {
        method: req.method,
        headers,
        body: body ? new Uint8Array(body) : undefined,
        redirect: "manual",
      });
    } catch (err) {
      this.log.warn(`upstream unreachable: ${String(err)}`);
      return plain(502, "GitHub is unreachable");
    }
    if (up.status === 401 || up.status === 403) {
      return plain(502, "GitHub refused the platform's credentials");
    }
    res.status(up.status);
    for (const h of ["content-type", "cache-control", "expires", "pragma"]) {
      const v = up.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    if (!up.body) return res.end();
    Readable.fromWeb(up.body as unknown as WebReadableStream).pipe(res);
  }

  private async authenticate(req: Request): Promise<GitGrant | null> {
    const header = req.get("authorization") ?? "";
    if (!header.startsWith("Basic ")) return null;
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const token = decoded.slice(decoded.indexOf(":") + 1);
    try {
      return await this.tokens.verifyGit(token);
    } catch {
      return null;
    }
  }
}

function readBody(req: Request, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
