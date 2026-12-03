import { randomBytes } from "node:crypto";
import { DockerClient, DockerError, LogDemuxer } from "./docker.js";
import { buildSandboxEnv, platformSecretValues } from "./env.js";
import { readTar, safeRelative, writeTar } from "./tar.js";

export const SANDBOX_IMAGES = {
  typescript: process.env.AIEM_SANDBOX_IMAGE_TYPESCRIPT ?? "aiem/sandbox-typescript:1",
  egress: process.env.AIEM_SANDBOX_IMAGE_EGRESS ?? "aiem/sandbox-egress:1",
} as const;

/** Defaults and hard ceilings (spec Part 17: every run is bounded). */
export const SANDBOX_DEFAULTS = {
  timeoutMs: 10 * 60_000,
  maxTimeoutMs: 60 * 60_000,
  memoryMb: 2048,
  cpus: 2,
  pids: 512,
  workspaceMb: 2048,
  tmpMb: 512,
  homeMb: 1024,
  outputBytes: 1024 * 1024,
} as const;

/** Hosts every TypeScript run may reach unless the caller narrows the list. */
export const DEFAULT_ALLOW_HOSTS = ["registry.npmjs.org"];

export interface SandboxSpec {
  /** Label for audit and cleanup, e.g. the agent run ID. */
  runId: string;
  command: string[];
  image?: string;
  env?: Record<string, string>;
  /** Files written into /workspace before the command starts (relative paths). */
  files?: Record<string, string | Buffer>;
  /** Egress allow-list: "host", "host:port" or "*.suffix". Default: the npm registry. */
  allowHosts?: string[];
  timeoutMs?: number;
  memoryMb?: number;
  cpus?: number;
  pids?: number;
  workspaceMb?: number;
  outputBytes?: number;
  /** Files or directories (relative to /workspace) to read back before the sandbox is removed. */
  collect?: string[];
}

export interface EgressEvent {
  method: string;
  host: string;
  port: number;
  allowed: boolean;
  reason?: string;
}

export interface SandboxResult {
  exitCode: number | null;
  timedOut: boolean;
  oomKilled: boolean;
  stdout: string;
  stderr: string;
  /** Output beyond the cap was dropped. */
  truncated: boolean;
  durationMs: number;
  egress: EgressEvent[];
  /** Collected files, keyed by path relative to /workspace. */
  files: Map<string, Buffer>;
}

export class SandboxUnavailable extends Error {}

const LABEL = "dev.aiem.sandbox";
/**
 * The container's own process: holds the workspace (a tmpfs volume, so it only exists while the
 * container runs) until the runner is done. Commands run beside it through the exec API.
 */
const KEEPER = ["sleep", "86400"];

/**
 * Sandbox Runner v1 (MA-9): one locked-down container per command on the local Docker daemon.
 *
 * - Network: a per-run internal network with no route out. The only way out is a per-run
 *   egress proxy container that allows the listed hosts and logs every attempt.
 * - Limits: CPU, memory (no swap), process count, a size-capped tmpfs workspace, capped output,
 *   and a hard kill at the timeout.
 * - Hardening: unprivileged user, read-only root filesystem, all capabilities dropped,
 *   no-new-privileges, init process, no host mounts.
 * - Environment: built only from what the caller lists; credential-like names and platform
 *   secret values are refused (env.ts).
 */
export class SandboxRunner {
  constructor(
    private readonly docker = new DockerClient(),
    private readonly secretValues: string[] = platformSecretValues(),
  ) {}

  /** Is Docker reachable and are the images built? Returns a reason when not. */
  async check(image: string = SANDBOX_IMAGES.typescript): Promise<string | null> {
    if (!(await this.docker.ping())) return `Docker is not reachable at ${this.docker.socketPath}`;
    for (const img of [image, SANDBOX_IMAGES.egress]) {
      if (!(await this.docker.imageExists(img))) {
        return `image ${img} is missing: run "pnpm sandbox:images"`;
      }
    }
    return null;
  }

  async run(spec: SandboxSpec): Promise<SandboxResult> {
    const image = spec.image ?? SANDBOX_IMAGES.typescript;
    const problem = await this.check(image);
    if (problem) throw new SandboxUnavailable(problem);
    if (!spec.command.length) throw new Error("command is required");
    const timeoutMs = Math.min(
      spec.timeoutMs ?? SANDBOX_DEFAULTS.timeoutMs,
      SANDBOX_DEFAULTS.maxTimeoutMs,
    );
    const memoryMb = spec.memoryMb ?? SANDBOX_DEFAULTS.memoryMb;
    const outputCap = spec.outputBytes ?? SANDBOX_DEFAULTS.outputBytes;
    const allow = (spec.allowHosts ?? DEFAULT_ALLOW_HOSTS).join(",");
    if (!/^[A-Za-z0-9.*:,_-]*$/.test(allow)) throw new Error("invalid allow-list");

    const name = `aiem-sbx-${spec.runId.replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 40)}-${randomBytes(4).toString("hex")}`;
    const labels = { [LABEL]: "1", [`${LABEL}.run`]: spec.runId };
    // Build the environment first: a refused variable must fail before anything is created.
    const env = buildSandboxEnv(spec.env ?? {}, this.secretValues, "http://egress:3128");

    const d = this.docker;
    const network = `${name}-net`;
    const volume = `${name}-ws`;
    const created: { containers: string[]; network?: string; volume?: string } = { containers: [] };
    const started = Date.now();
    try {
      await d.call("POST", "/networks/create", {
        Name: network,
        Driver: "bridge",
        Internal: true,
        Labels: labels,
      });
      created.network = network;
      await d.call("POST", "/volumes/create", {
        Name: volume,
        Driver: "local",
        DriverOpts: {
          type: "tmpfs",
          device: "tmpfs",
          o: `size=${spec.workspaceMb ?? SANDBOX_DEFAULTS.workspaceMb}m,uid=10001,gid=10001,mode=0755`,
        },
        Labels: labels,
      });
      created.volume = volume;

      const hardening = {
        ReadonlyRootfs: true,
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges:true"],
        Init: true,
        Privileged: false,
        IpcMode: "private",
      };

      // Egress proxy: on the run's internal network (alias "egress") and the default bridge.
      const egress = await d.call<{ Id: string }>(
        "POST",
        `/containers/create?name=${name}-egress`,
        {
          Image: SANDBOX_IMAGES.egress,
          Env: [`AIEM_EGRESS_ALLOW=${allow}`],
          Labels: labels,
          HostConfig: {
            ...hardening,
            NetworkMode: network,
            Memory: 128 * 1024 * 1024,
            MemorySwap: 128 * 1024 * 1024,
            NanoCpus: 500_000_000,
            PidsLimit: 64,
            ExtraHosts: ["host.docker.internal:host-gateway"],
          },
          NetworkingConfig: { EndpointsConfig: { [network]: { Aliases: ["egress"] } } },
        },
      );
      created.containers.push(egress.Id);
      await d.call("POST", "/networks/bridge/connect", { Container: egress.Id });
      await d.call("POST", `/containers/${egress.Id}/start`);
      await this.waitForListening(egress.Id);

      const sandbox = await d.call<{ Id: string }>("POST", `/containers/create?name=${name}`, {
        Image: image,
        Entrypoint: KEEPER,
        Cmd: [],
        Env: env,
        User: "10001:10001",
        WorkingDir: "/workspace",
        Labels: labels,
        AttachStdout: false,
        AttachStderr: false,
        HostConfig: {
          ...hardening,
          NetworkMode: network,
          Memory: memoryMb * 1024 * 1024,
          MemorySwap: memoryMb * 1024 * 1024,
          NanoCpus: Math.round((spec.cpus ?? SANDBOX_DEFAULTS.cpus) * 1e9),
          PidsLimit: spec.pids ?? SANDBOX_DEFAULTS.pids,
          Ulimits: [{ Name: "nofile", Soft: 4096, Hard: 4096 }],
          Tmpfs: {
            "/tmp": `rw,nosuid,nodev,size=${SANDBOX_DEFAULTS.tmpMb}m`,
            "/home/sandbox": `rw,nosuid,nodev,size=${SANDBOX_DEFAULTS.homeMb}m,uid=10001,gid=10001`,
          },
          Mounts: [{ Type: "volume", Source: volume, Target: "/workspace" }],
        },
      });
      created.containers.push(sandbox.Id);
      await d.call("POST", `/containers/${sandbox.Id}/start`);
      if (spec.files && Object.keys(spec.files).length) {
        await d.call(
          "PUT",
          `/containers/${sandbox.Id}/archive?path=/workspace`,
          writeTar(spec.files),
          {
            "content-type": "application/x-tar",
          },
        );
      }

      const exec = await d.call<{ Id: string }>("POST", `/containers/${sandbox.Id}/exec`, {
        Cmd: spec.command,
        User: "10001:10001",
        WorkingDir: "/workspace",
        AttachStdout: true,
        AttachStderr: true,
        Tty: false,
      });
      const stream = await d.raw(
        "POST",
        `/exec/${exec.Id}/start`,
        { Detach: false, Tty: false },
        {},
        0,
      );
      const output = this.collectOutput(stream, outputCap);

      let timedOut = false;
      const timer = new Promise<"timeout">((r) =>
        setTimeout(() => r("timeout"), timeoutMs).unref(),
      );
      if ((await Promise.race([output.then(() => "done" as const), timer])) === "timeout") {
        timedOut = true;
        // Kill everything: the container is this run's alone.
        await d.quietly(d.call("POST", `/containers/${sandbox.Id}/kill?signal=SIGKILL`));
      }
      const out = await output;
      const info = await d.call<{ ExitCode: number | null; Running: boolean }>(
        "GET",
        `/exec/${exec.Id}/json`,
      );
      const state = await d.call<{ State: { OOMKilled: boolean; Running: boolean } }>(
        "GET",
        `/containers/${sandbox.Id}/json`,
      );
      const files = new Map<string, Buffer>();
      if (!timedOut && state.State.Running) {
        for (const path of spec.collect ?? []) {
          for (const [name, data] of await this.readFiles(sandbox.Id, path)) files.set(name, data);
        }
      }
      return {
        exitCode: timedOut ? null : info.ExitCode,
        timedOut,
        oomKilled: state.State.OOMKilled || info.ExitCode === 137,
        stdout: out.stdout,
        stderr: out.stderr,
        truncated: out.truncated,
        durationMs: Date.now() - started,
        egress: await this.egressEvents(egress.Id),
        files,
      };
    } finally {
      for (const id of created.containers.reverse()) {
        await d.quietly(d.call("DELETE", `/containers/${id}?force=1&v=0`)).catch(() => undefined);
      }
      if (created.network)
        await d.quietly(d.call("DELETE", `/networks/${created.network}`)).catch(() => undefined);
      if (created.volume) {
        await d.quietly(d.call("DELETE", `/volumes/${created.volume}`)).catch(() => undefined);
      }
    }
  }

  /** Reads a file or directory under /workspace from a running sandbox container. */
  private async readFiles(containerId: string, path: string): Promise<Map<string, Buffer>> {
    const rel = safeRelative(path);
    const res = await this.docker.raw(
      "GET",
      `/containers/${containerId}/archive?path=${encodeURIComponent(`/workspace/${rel}`)}`,
    );
    const chunks: Buffer[] = [];
    for await (const c of res) chunks.push(c as Buffer);
    if (res.statusCode === 404) return new Map();
    if ((res.statusCode ?? 500) >= 400) {
      throw new DockerError(res.statusCode ?? 500, Buffer.concat(chunks).toString());
    }
    // Docker names entries after the last path segment ("out.txt" or "dist/a.js").
    const parent = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/") + 1) : "";
    const files = new Map<string, Buffer>();
    for (const [name, data] of readTar(Buffer.concat(chunks))) files.set(parent + name, data);
    return files;
  }

  /** Removes sandbox containers, networks and volumes left by crashed processes. */
  async reap(olderThanMs = 2 * 60 * 60_000): Promise<number> {
    const d = this.docker;
    const filters = encodeURIComponent(JSON.stringify({ label: [`${LABEL}=1`] }));
    const cutoff = (Date.now() - olderThanMs) / 1000;
    let removed = 0;
    const containers = await d.call<{ Id: string; Created: number }[]>(
      "GET",
      `/containers/json?all=1&filters=${filters}`,
    );
    for (const c of containers.filter((c) => c.Created < cutoff)) {
      await d.quietly(d.call("DELETE", `/containers/${c.Id}?force=1`));
      removed++;
    }
    const networks = await d.call<{ Id: string; Created: string }[]>(
      "GET",
      `/networks?filters=${filters}`,
    );
    for (const n of networks.filter((n) => Date.parse(n.Created) / 1000 < cutoff)) {
      await d.quietly(d.call("DELETE", `/networks/${n.Id}`));
      removed++;
    }
    const volumes = await d.call<{ Volumes: { Name: string; CreatedAt: string }[] | null }>(
      "GET",
      `/volumes?filters=${filters}`,
    );
    for (const v of (volumes.Volumes ?? []).filter(
      (v) => Date.parse(v.CreatedAt) / 1000 < cutoff,
    )) {
      await d.quietly(d.call("DELETE", `/volumes/${v.Name}`));
      removed++;
    }
    return removed;
  }

  private async logs(id: string): Promise<string> {
    const res = await this.docker.raw("GET", `/containers/${id}/logs?stdout=1&stderr=1`);
    const parts: Buffer[] = [];
    const demux = new LogDemuxer((_s, data) => parts.push(data));
    for await (const c of res) demux.push(c as Buffer);
    return Buffer.concat(parts).toString("utf8");
  }

  private async waitForListening(id: string): Promise<void> {
    for (let i = 0; i < 100; i++) {
      if ((await this.logs(id)).includes('"event":"listening"')) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("the egress proxy did not start");
  }

  private async egressEvents(id: string): Promise<EgressEvent[]> {
    const events: EgressEvent[] = [];
    for (const line of (await this.logs(id)).split("\n")) {
      try {
        const e = JSON.parse(line) as EgressEvent & { event?: string };
        if (!e.event && e.host)
          events.push({
            method: e.method,
            host: e.host,
            port: e.port,
            allowed: e.allowed,
            reason: e.reason,
          });
      } catch {
        /* not a log line */
      }
    }
    return events;
  }

  /** Reads a command's multiplexed output, keeping at most `cap` bytes per stream. */
  private async collectOutput(res: AsyncIterable<unknown>, cap: number) {
    const kept = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
    const size = { stdout: 0, stderr: 0 };
    let truncated = false;
    const demux = new LogDemuxer((stream, data) => {
      const room = cap - size[stream];
      if (room <= 0) {
        truncated = true;
        return;
      }
      if (data.length > room) truncated = true;
      const slice = data.subarray(0, room);
      kept[stream].push(slice);
      size[stream] += slice.length;
    });
    for await (const c of res) demux.push(c as Buffer);
    return {
      stdout: Buffer.concat(kept.stdout).toString("utf8"),
      stderr: Buffer.concat(kept.stderr).toString("utf8"),
      truncated,
    };
  }
}
