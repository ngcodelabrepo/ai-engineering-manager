import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DockerClient } from "./docker.js";
import { SandboxEnvError } from "./env.js";
import { SandboxRunner, type SandboxSpec } from "./runner.js";

/**
 * MA-9 acceptance against a real Docker daemon: `pnpm --filter @aiem/api test:sandbox`.
 * Needs the images (`pnpm sandbox:images`). CI sets AIEM_REQUIRE_DOCKER=1 so a missing daemon
 * fails instead of skipping.
 */
vi.setConfig({ testTimeout: 120_000 });
const SECRET = "sk-ant-api03-pretend-platform-secret-value";
const docker = new DockerClient();
const runner = new SandboxRunner(docker, [SECRET]);
const problem = await runner.check().catch((e: Error) => e.message);
if (problem && process.env.AIEM_REQUIRE_DOCKER === "1")
  throw new Error(`sandbox tests need Docker: ${problem}`);

/** Runs a Node script inside the sandbox. */
function node(runId: string, script: string, extra: Partial<SandboxSpec> = {}) {
  return runner.run({ runId, command: ["node", "-e", script], timeoutMs: 30_000, ...extra });
}

async function leftovers(runId: string) {
  const f = encodeURIComponent(JSON.stringify({ label: [`dev.aiem.sandbox.run=${runId}`] }));
  const c = await docker.call<unknown[]>("GET", `/containers/json?all=1&filters=${f}`);
  const n = await docker.call<unknown[]>("GET", `/networks?filters=${f}`);
  const v = await docker.call<{ Volumes: unknown[] | null }>("GET", `/volumes?filters=${f}`);
  return c.length + n.length + (v.Volumes ?? []).length;
}

describe.skipIf(Boolean(problem))("sandbox runner on Docker", () => {
  let host: Server;
  let hostPort: number;
  let bridgeGateway: string;

  beforeAll(async () => {
    // A service on the host: reachable only through the proxy, only when allowed.
    host = createServer((_req, res) => res.end("hello from the host"));
    await new Promise<void>((r) => host.listen(0, "0.0.0.0", r));
    hostPort = (host.address() as AddressInfo).port;
    const bridge = await docker.call<{ IPAM: { Config: { Gateway?: string }[] } }>(
      "GET",
      "/networks/bridge",
    );
    bridgeGateway = bridge.IPAM.Config.find((c) => c.Gateway)?.Gateway ?? "172.17.0.1";
  });
  afterAll(() => new Promise((r) => host?.close(r)));

  it("runs as an unprivileged user on a read-only root with no capabilities", async () => {
    const r = await runner.run({
      runId: "basics",
      command: [
        "sh",
        "-c",
        "id -u; grep CapEff /proc/self/status; (echo x > /etc/x) 2>/dev/null || echo ro-root; cat in/data.txt; echo built > out.txt",
      ],
      files: { "in/data.txt": "input ok" },
      collect: ["out.txt", "in", "missing.txt"],
    });
    expect(r.exitCode).toBe(0);
    const lines = r.stdout.trim().split("\n");
    expect(lines[0]).toBe("10001");
    expect(lines[1]).toMatch(/CapEff:\s+0{16}/);
    expect(lines).toContain("ro-root");
    expect(lines).toContain("input ok");
    expect(r.files.get("out.txt")?.toString()).toBe("built\n");
    expect(r.files.get("in/data.txt")?.toString()).toBe("input ok");
    expect(r.files.has("missing.txt")).toBe(false);
    expect(await leftovers("basics")).toBe(0);
  });

  describe("egress (acceptance: no egress to non-allowed hosts)", () => {
    it("has no direct route out: public IPs and the host are unreachable", async () => {
      const r = await node(
        "egress-direct",
        `const net = require("net");
         const t = (h, p) => new Promise((ok) => {
           const s = net.connect({ host: h, port: p, timeout: 3000 });
           s.on("connect", () => { ok("CONNECTED"); s.destroy(); });
           s.on("timeout", () => { ok("timeout"); s.destroy(); });
           s.on("error", (e) => ok(e.code));
         });
         (async () => console.log(JSON.stringify([await t("1.1.1.1", 443), await t("${bridgeGateway}", ${hostPort})])))();`,
      );
      const [pub, hostDirect] = JSON.parse(r.stdout.trim()) as string[];
      expect(pub).not.toBe("CONNECTED");
      expect(hostDirect).not.toBe("CONNECTED");
    });

    it("refuses hosts off the allow-list through the proxy, and logs the attempt", async () => {
      const r = await node(
        "egress-denied",
        `fetch("https://example.com/").then((x) => console.log("status", x.status), (e) => console.log("failed", e.cause?.code ?? e.message));`,
      );
      expect(r.stdout).not.toMatch(/status 200/);
      expect(r.egress).toContainEqual(
        expect.objectContaining({ host: "example.com", port: 443, allowed: false }),
      );
    });

    it("reaches an allowed host only through the proxy", async () => {
      const script = `fetch("http://host.docker.internal:${hostPort}/").then(async (x) => console.log(x.status, await x.text()), (e) => console.log("failed", e.cause?.code ?? e.message));`;
      const allowed = await node("egress-allowed", script, {
        allowHosts: [`host.docker.internal:${hostPort}`],
      });
      expect(allowed.stdout.trim()).toBe("200 hello from the host");
      expect(allowed.egress).toEqual([
        expect.objectContaining({ host: "host.docker.internal", port: hostPort, allowed: true }),
      ]);
      // The same request without the entry is refused.
      const denied = await node("egress-not-listed", script);
      expect(denied.stdout).not.toContain("hello from the host");
      expect(denied.egress[0]).toMatchObject({ allowed: false });
    });

    it("never reaches the cloud metadata address, even when listed", async () => {
      const r = await node(
        "egress-metadata",
        `fetch("http://169.254.169.254/latest/meta-data/").then((x) => console.log("status", x.status), (e) => console.log("failed"));`,
        { allowHosts: ["169.254.169.254:80"] },
      );
      // Node tunnels proxied requests with CONNECT, so a refusal surfaces as a failed fetch.
      expect(r.stdout.trim()).not.toMatch(/status 200/);
      expect(r.egress[0]).toMatchObject({
        allowed: false,
        reason: expect.stringMatching(/never allowed/),
      });
    });
  });

  describe("environment (acceptance: no secrets in the container)", () => {
    it("contains only the variables the runner sets and the caller listed", async () => {
      process.env.AIEM_TEST_GITHUB_TOKEN = "ghp_this-must-never-enter-a-sandbox";
      try {
        const r = await runner.run({
          runId: "env",
          command: ["env"],
          env: { CI: "1", GIT_AUTHOR_NAME: "AI Dev" },
        });
        const names = r.stdout
          .trim()
          .split("\n")
          .map((l) => l.slice(0, l.indexOf("=")));
        expect(r.stdout).not.toContain(SECRET);
        expect(r.stdout).not.toContain("ghp_this-must-never-enter-a-sandbox");
        for (const n of names) expect(n).not.toMatch(/KEY|TOKEN|SECRET|PASSWORD|DATABASE_URL/);
        expect(names).toEqual(
          expect.arrayContaining(["CI", "GIT_AUTHOR_NAME", "HTTPS_PROXY", "HOME", "PATH"]),
        );
        // Nothing from this process leaks in by inheritance.
        for (const n of ["AIEM_TEST_GITHUB_TOKEN", "DATABASE_URL", "ANTHROPIC_API_KEY", "USER"]) {
          expect(names).not.toContain(n);
        }
      } finally {
        delete process.env.AIEM_TEST_GITHUB_TOKEN;
      }
    });

    it("refuses credential variables and secret values before creating anything", async () => {
      await expect(
        runner.run({ runId: "env-bad", command: ["true"], env: { GITHUB_TOKEN: "x" } }),
      ).rejects.toThrow(SandboxEnvError);
      await expect(
        runner.run({ runId: "env-bad", command: ["true"], env: { NOTE: `see ${SECRET}` } }),
      ).rejects.toThrow(/platform secret/);
      expect(await leftovers("env-bad")).toBe(0);
    });
  });

  describe("limits (acceptance: killed at timeout)", () => {
    it("kills the command at the timeout and cleans up", async () => {
      const started = Date.now();
      const r = await runner.run({ runId: "timeout", command: ["sleep", "600"], timeoutMs: 1500 });
      expect(r.timedOut).toBe(true);
      expect(r.exitCode).toBeNull();
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(await leftovers("timeout")).toBe(0);
    });

    it("stops runaway memory, output, processes and disk", async () => {
      const mem = await node(
        "oom",
        `const a = []; for (;;) a.push(Buffer.alloc(8 * 1024 * 1024, 1));`,
        {
          memoryMb: 128,
        },
      );
      expect(mem.oomKilled || mem.exitCode === 137).toBe(true);

      const out = await node("output", `process.stdout.write("x".repeat(3 * 1024 * 1024))`, {
        outputBytes: 4096,
      });
      expect(out.truncated).toBe(true);
      expect(out.stdout.length).toBe(4096);

      const pids = await runner.run({
        runId: "pids",
        command: [
          "sh",
          "-c",
          "i=0; while [ $i -lt 100 ]; do sleep 30 & i=$((i+1)); done 2>&1; echo spawned",
        ],
        pids: 20,
        timeoutMs: 15_000,
      });
      expect(`${pids.stdout}${pids.stderr}`).toMatch(
        /fork|Resource temporarily unavailable|Cannot/i,
      );

      const disk = await node(
        "disk",
        `try { require("fs").writeFileSync("big.bin", Buffer.alloc(64 * 1024 * 1024)); console.log("wrote") } catch (e) { console.log(e.code) }`,
        { workspaceMb: 16 },
      );
      expect(disk.stdout.trim()).toBe("ENOSPC");
    });
  });

  it("MD-1: can keep the workspace on disk, writable by the sandbox user, outside its memory", async () => {
    const r = await runner.run({
      runId: "disk-workspace",
      allowHosts: [],
      workspaceOnDisk: true,
      memoryMb: 256,
      command: [
        "sh",
        "-c",
        // 400 MB written to the workspace would not fit a 256 MB sandbox if it were in memory.
        "id -u; head -c 419430400 /dev/zero > /workspace/big && wc -c < /workspace/big; grep -c ' /workspace tmpfs ' /proc/mounts || true",
      ],
      timeoutMs: 120_000,
    });
    expect(r.exitCode, r.stdout + r.stderr).toBe(0);
    const [uid, size, tmpfsMounts] = r.stdout.trim().split("\n");
    expect(uid).toBe("10001");
    expect(size).toBe(String(400 * 1024 * 1024));
    expect(tmpfsMounts).toBe("0");
  });

  it("reaps leftovers from crashed processes", async () => {
    // A unique name each time, so an earlier interrupted test run can't get in the way.
    const run = `orphan-${Date.now().toString(36)}`;
    await docker.call("POST", "/networks/create", {
      Name: `aiem-sbx-${run}-net`,
      Internal: true,
      Labels: { "dev.aiem.sandbox": "1", "dev.aiem.sandbox.run": run },
    });
    expect(await leftovers(run)).toBe(1);
    await new Promise((r) => setTimeout(r, 1100));
    expect(await runner.reap(1000)).toBeGreaterThanOrEqual(1);
    expect(await leftovers(run)).toBe(0);
  });
});

describe.skipIf(Boolean(problem))("sandbox sessions", () => {
  it("keeps the workspace across commands and holds credentials outside it", async () => {
    const s = await runner.open({ runId: "session" });
    try {
      await s.writeFiles({ "a.txt": "one" });
      expect((await s.exec(["sh", "-c", "cat a.txt; echo two > b.txt"])).stdout).toBe("one");
      expect((await s.exec(["cat", "b.txt"])).stdout).toBe("two\n");
      await s.writeSecret("gateway-token", "run-scoped-value");
      const r = await s.exec([
        "node",
        "-e",
        `const fs = require("fs");
         const st = fs.statSync("/run/aiem/gateway-token");
         console.log(JSON.stringify({
           value: fs.readFileSync("/run/aiem/gateway-token", "utf8"),
           mode: (st.mode & 0o777).toString(8),
           uid: st.uid,
           inEnv: Object.values(process.env).some((v) => v.includes("run-scoped-value")),
           inWorkspace: fs.readdirSync("/workspace"),
         }));`,
      ]);
      expect(JSON.parse(r.stdout)).toEqual({
        value: "run-scoped-value",
        mode: "400",
        uid: 10001,
        inEnv: false,
        inWorkspace: ["a.txt", "b.txt"],
      });
      expect((await s.readFiles("b.txt")).get("b.txt")?.toString()).toBe("two\n");
      await expect(s.writeSecret("../x", "v")).rejects.toThrow();
    } finally {
      await s.close();
    }
    expect(await leftovers("session")).toBe(0);
  });

  it("a timeout kills the session for good", async () => {
    const s = await runner.open({ runId: "session-timeout" });
    try {
      expect((await s.exec(["sleep", "60"], { timeoutMs: 1000 })).timedOut).toBe(true);
      await expect(s.exec(["true"])).rejects.toThrow(/killed/);
    } finally {
      await s.close();
    }
  });
});
