import { generateKeyPairSync } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GitHubApiError, GitHubAppClient } from "./app-client.js";

/** GitHub's error bodies, as the real client turns them into messages. */
describe("GitHub API errors", () => {
  let server: Server;
  let client: GitHubAppClient;
  let reply: { status: number; body: unknown } = { status: 200, body: {} };

  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.body));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    client = new GitHubAppClient({
      appId: "1",
      slug: "test",
      privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    });
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("keeps a 422's reasons, not just 'Validation Failed'", async () => {
    reply = {
      status: 422,
      body: {
        message: "Validation Failed",
        errors: [
          { resource: "PullRequest", code: "custom", message: "No commits between main and ai/x" },
          { resource: "PullRequest", field: "head", code: "invalid" },
        ],
      },
    };
    const err = await client.getInstallation(1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubApiError);
    expect((err as GitHubApiError).status).toBe(422);
    expect((err as Error).message).toBe(
      "GitHub 422: Validation Failed (No commits between main and ai/x; head invalid)",
    );
  });

  it("retries opening a pull request GitHub refused with 422, then gives its reason", async () => {
    let calls = 0;
    let asked: unknown;
    server.removeAllListeners("request");
    server.on("request", (req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url?.includes("/access_tokens")) {
        let raw = "";
        req.on("data", (c: Buffer) => (raw += c.toString()));
        req.on("end", () => (asked = (JSON.parse(raw) as { permissions: unknown }).permissions));
        res.writeHead(201).end(JSON.stringify({ token: "t", expires_at: "2099-01-01T00:00:00Z" }));
        return;
      }
      calls++;
      if (calls < 3) {
        res
          .writeHead(422)
          .end(
            JSON.stringify({ message: "Validation Failed", errors: [{ message: "head invalid" }] }),
          );
      } else {
        res
          .writeHead(201)
          .end(JSON.stringify({ number: 7, html_url: "https://github.com/a/b/pull/7" }));
      }
    });
    const pr = await client.createPullRequest(1, 2, "a/b", {
      title: "t",
      head: "ai/x",
      base: "main",
      body: "b",
    });
    expect(pr).toEqual({ number: 7, url: "https://github.com/a/b/pull/7" });
    expect(calls).toBe(3);
    // GitHub must be able to read both branches ("not all refs are readable" otherwise).
    expect(asked).toEqual({ pull_requests: "write", contents: "read", metadata: "read" });
  }, 15_000);

  it("is unchanged when GitHub gives no details", async () => {
    server.removeAllListeners("request");
    server.on("request", (_req, res) => {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "Not Found" }));
    });
    const err = await client.getInstallation(1).catch((e: unknown) => e);
    expect((err as Error).message).toBe("GitHub 404: Not Found");
  });
});
