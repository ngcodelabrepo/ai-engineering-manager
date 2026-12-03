import { request, type IncomingMessage } from "node:http";

/** Docker Engine API version the runner speaks (Docker 25+). */
const API = "/v1.44";

export class DockerError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Minimal Docker Engine API client over the local socket (no dependencies, no docker CLI).
 * DOCKER_HOST may point to another unix socket; TCP daemons are not supported on purpose.
 */
export class DockerClient {
  readonly socketPath: string;

  constructor(socketPath?: string) {
    const fromEnv = process.env.DOCKER_HOST?.startsWith("unix://")
      ? process.env.DOCKER_HOST.slice("unix://".length)
      : undefined;
    this.socketPath = socketPath ?? fromEnv ?? "/var/run/docker.sock";
  }

  /** Raw request; resolves with the response stream for the caller to consume. */
  raw(
    method: string,
    path: string,
    body?: Buffer | string | object,
    headers: Record<string, string> = {},
    timeoutMs = 60_000,
  ): Promise<IncomingMessage> {
    const payload =
      body === undefined
        ? undefined
        : Buffer.isBuffer(body) || typeof body === "string"
          ? Buffer.from(body)
          : Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const req = request(
        {
          socketPath: this.socketPath,
          method,
          path: API + path,
          headers: {
            ...(payload && !headers["content-type"] ? { "content-type": "application/json" } : {}),
            ...(payload ? { "content-length": String(payload.length) } : {}),
            ...headers,
          },
          timeout: timeoutMs,
        },
        resolve,
      );
      req.on("timeout", () => req.destroy(new Error(`docker ${method} ${path} timed out`)));
      req.on("error", reject);
      req.end(payload);
    });
  }

  async call<T = unknown>(
    method: string,
    path: string,
    body?: Buffer | string | object,
    headers?: Record<string, string>,
    timeoutMs?: number,
  ): Promise<T> {
    const res = await this.raw(method, path, body, headers, timeoutMs);
    const chunks: Buffer[] = [];
    for await (const c of res) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    if ((res.statusCode ?? 500) >= 400) {
      let message = text;
      try {
        message = (JSON.parse(text) as { message?: string }).message ?? text;
      } catch {
        /* plain text */
      }
      throw new DockerError(res.statusCode ?? 500, `docker ${method} ${path}: ${message.trim()}`);
    }
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as T;
    }
  }

  async ping(): Promise<boolean> {
    try {
      return (await this.call<string>("GET", "/_ping", undefined, {}, 3000)) === "OK";
    } catch {
      return false;
    }
  }

  async imageExists(image: string): Promise<boolean> {
    try {
      await this.call("GET", `/images/${encodeURIComponent(image)}/json`);
      return true;
    } catch (err) {
      if (err instanceof DockerError && err.status === 404) return false;
      throw err;
    }
  }

  /** Ignores "not found": cleanup must be idempotent. */
  async quietly(p: Promise<unknown>): Promise<void> {
    try {
      await p;
    } catch (err) {
      if (!(err instanceof DockerError && (err.status === 404 || err.status === 409))) throw err;
    }
  }
}

/** Splits Docker's multiplexed log stream (8-byte frame headers) into stdout and stderr. */
export class LogDemuxer {
  private buf = Buffer.alloc(0);
  constructor(private readonly onFrame: (stream: "stdout" | "stderr", data: Buffer) => void) {}

  push(chunk: Buffer) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 8) {
      const size = this.buf.readUInt32BE(4);
      if (this.buf.length < 8 + size) return;
      const type = this.buf[0];
      const data = this.buf.subarray(8, 8 + size);
      this.buf = this.buf.subarray(8 + size);
      if (type === 1 || type === 2) this.onFrame(type === 1 ? "stdout" : "stderr", data);
    }
  }
}
