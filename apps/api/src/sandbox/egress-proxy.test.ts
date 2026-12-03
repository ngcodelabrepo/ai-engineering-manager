import { connect } from "node:net";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

interface Rule {
  wildcard: boolean;
  host: string;
  port: number | null;
}
interface EgressModule {
  parseAllowList(text: string): Rule[];
  isAllowed(rules: Rule[], host: string, port: number): boolean;
  addressClass(ip: string): "blocked" | "private" | "public";
  startProxy(rules: Rule[], port: number, host: string): import("node:http").Server;
}

const file = resolve(import.meta.dirname, "../../../../infra/sandbox/egress-proxy.mjs");
let m: EgressModule;
beforeAll(async () => {
  m = (await import(pathToFileURL(file).href)) as EgressModule;
});

describe("egress allow-list rules", () => {
  it("matches hosts, ports and wildcards exactly", () => {
    const rules = m.parseAllowList(
      "registry.npmjs.org, *.githubusercontent.com, host.docker.internal:3001",
    );
    expect(m.isAllowed(rules, "registry.npmjs.org", 443)).toBe(true);
    expect(m.isAllowed(rules, "REGISTRY.npmjs.org.", 443)).toBe(true);
    expect(m.isAllowed(rules, "registry.npmjs.org", 22)).toBe(false);
    expect(m.isAllowed(rules, "evil-registry.npmjs.org", 443)).toBe(false);
    expect(m.isAllowed(rules, "registry.npmjs.org.evil.com", 443)).toBe(false);
    expect(m.isAllowed(rules, "raw.githubusercontent.com", 443)).toBe(true);
    expect(m.isAllowed(rules, "githubusercontent.com", 443)).toBe(false);
    expect(m.isAllowed(rules, "host.docker.internal", 3001)).toBe(true);
    expect(m.isAllowed(rules, "host.docker.internal", 5432)).toBe(false);
    expect(m.isAllowed(rules, "example.com", 443)).toBe(false);
    expect(() => m.parseAllowList("http://x.com")).toThrow();
  });

  it("never reaches metadata, loopback or link-local, and treats private ranges specially", () => {
    expect(m.addressClass("169.254.169.254")).toBe("blocked");
    expect(m.addressClass("127.0.0.1")).toBe("blocked");
    expect(m.addressClass("0.0.0.0")).toBe("blocked");
    expect(m.addressClass("::1")).toBe("blocked");
    expect(m.addressClass("::ffff:169.254.169.254")).toBe("blocked");
    expect(m.addressClass("10.1.2.3")).toBe("private");
    expect(m.addressClass("172.17.0.1")).toBe("private");
    expect(m.addressClass("192.168.1.1")).toBe("private");
    expect(m.addressClass("104.16.1.1")).toBe("public");
  });
});

describe("egress proxy refusals", () => {
  let server: import("node:http").Server;
  let port: number;
  beforeAll(async () => {
    server = m.startProxy(m.parseAllowList("localhost:9,169.254.169.254:80"), 0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise((r) => server.close(r)));

  const tunnel = (target: string) =>
    new Promise<string>((done) => {
      const s = connect(port, "127.0.0.1", () =>
        s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`),
      );
      let buf = "";
      s.on("data", (c) => (buf += c.toString()));
      s.on("close", () => done(buf));
      s.on("end", () => done(buf));
    });

  it("refuses CONNECT to hosts off the list", async () => {
    expect(await tunnel("example.com:443")).toMatch(/^HTTP\/1.1 403[\s\S]*not on the allow-list/);
  });

  it("refuses listed hosts that resolve to loopback or metadata addresses", async () => {
    expect(await tunnel("localhost:9")).toMatch(/403[\s\S]*never allowed/);
    const res = await new Promise<{ status?: number; body: string }>((done) => {
      const req = request(
        {
          host: "127.0.0.1",
          port,
          path: "http://169.254.169.254/latest/meta-data/",
          method: "GET",
        },
        (r) => {
          let body = "";
          r.on("data", (c) => (body += c));
          r.on("end", () => done({ status: r.statusCode, body }));
        },
      );
      req.end();
    });
    expect(res.status).toBe(403);
    expect(res.body).toMatch(/never allowed/);
  });
});
