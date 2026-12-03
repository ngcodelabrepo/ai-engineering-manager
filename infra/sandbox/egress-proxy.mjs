// Egress proxy for one sandbox run (docs/sandbox.md). Dependency-free Node.
//
// The sandbox sits on an internal Docker network with no route out; this proxy is its only way
// to the network. It serves HTTP proxy requests and HTTPS CONNECT tunnels, and only to hosts on
// the allow-list in AIEM_EGRESS_ALLOW (comma-separated "host" or "host:port", "*.suffix" allowed).
// Link-local and cloud metadata addresses are always refused; private addresses only when the
// host itself is listed (e.g. host.docker.internal for the platform's git proxy).
// Every decision is printed as one JSON line on stdout.
import { createServer, request as httpRequest } from "node:http";
import { connect } from "node:net";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const PORT = Number(process.env.AIEM_EGRESS_PORT ?? 3128);

/** Parses "a.com, *.b.org:443, host.docker.internal:3001" into rules. */
export function parseAllowList(text) {
  return (text ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .map((entry) => {
      const m = /^(\*\.)?([a-z0-9.-]+)(?::(\d{1,5}))?$/.exec(entry);
      if (!m) throw new Error(`bad allow-list entry: ${entry}`);
      return { wildcard: Boolean(m[1]), host: m[2], port: m[3] ? Number(m[3]) : null };
    });
}

/** Is host:port on the allow-list? Ports default to 80/443 when an entry gives none. */
export function isAllowed(rules, host, port) {
  const h = host.toLowerCase().replace(/\.$/, "");
  return rules.some((r) => {
    const hostOk = r.wildcard ? h.endsWith(`.${r.host}`) : h === r.host;
    const portOk = r.port === null ? port === 443 || port === 80 : port === r.port;
    return hostOk && portOk;
  });
}

/** Addresses never reachable through the proxy, and those that need an explicit entry. */
export function addressClass(ip) {
  if (ip.includes(":")) {
    const v = ip.toLowerCase();
    if (v === "::1" || v === "::") return "blocked";
    if (v.startsWith("fe80:") || v.startsWith("fd00:ec2")) return "blocked";
    if (v.startsWith("fc") || v.startsWith("fd")) return "private";
    if (v.startsWith("::ffff:")) return addressClass(v.slice(7));
    return "public";
  }
  const [a, b] = ip.split(".").map(Number);
  if (a === 169 && b === 254) return "blocked"; // link-local, cloud metadata
  if (a === 0 || a >= 224) return "blocked";
  if (a === 127) return "blocked";
  if (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  ) {
    return "private";
  }
  return "public";
}

function log(entry) {
  process.stdout.write(`${JSON.stringify({ t: new Date().toISOString(), ...entry })}\n`);
}

/** Resolves and checks a destination; returns the IP to connect to, or a refusal reason. */
async function decide(rules, host, port) {
  if (!isAllowed(rules, host, port)) return { reason: "host not on the allow-list" };
  let ip = host;
  if (!isIP(host)) {
    try {
      ip = (await lookup(host)).address;
    } catch {
      return { reason: "DNS lookup failed" };
    }
  }
  const cls = addressClass(ip);
  if (cls === "blocked") return { reason: `address ${ip} is never allowed` };
  // A public name that resolves to a private address (DNS rebinding) is refused; only hosts
  // listed exactly (not by wildcard) may be private, e.g. host.docker.internal.
  if (cls === "private" && !rules.some((r) => !r.wildcard && r.host === host.toLowerCase())) {
    return { reason: `address ${ip} is private` };
  }
  return { ip };
}

export function startProxy(rules, port = PORT, host = "0.0.0.0") {
  const server = createServer(async (req, res) => {
    // Plain HTTP through the proxy: absolute URI in the request line.
    let url;
    try {
      url = new URL(req.url);
    } catch {
      res.writeHead(400).end("absolute URL required\n");
      return;
    }
    const p = Number(url.port || 80);
    const d = await decide(rules, url.hostname, p);
    log({ method: req.method, host: url.hostname, port: p, allowed: !d.reason, reason: d.reason });
    if (d.reason) {
      res
        .writeHead(403, { "content-type": "text/plain" })
        .end(`egress blocked: ${url.hostname} (${d.reason})\n`);
      return;
    }
    const headers = { ...req.headers };
    delete headers["proxy-authorization"];
    delete headers["proxy-connection"];
    const up = httpRequest(
      {
        host: d.ip,
        port: p,
        method: req.method,
        path: url.pathname + url.search,
        headers,
        servername: url.hostname,
      },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.on("error", () =>
      res.headersSent ? res.destroy() : res.writeHead(502).end("upstream error\n"),
    );
    req.pipe(up);
  });

  server.on("connect", async (req, socket, head) => {
    const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(req.url ?? "");
    if (!m) {
      socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    const [, host, portText] = m;
    const p = Number(portText);
    const d = await decide(rules, host, p);
    log({ method: "CONNECT", host, port: p, allowed: !d.reason, reason: d.reason });
    if (d.reason) {
      socket.end(
        `HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\n\r\negress blocked: ${host} (${d.reason})\n`,
      );
      return;
    }
    const up = connect(p, d.ip, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head?.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on("error", () => socket.destroy());
    socket.on("error", () => up.destroy());
  });

  server.listen(port, host, () =>
    log({ event: "listening", port, allow: process.env.AIEM_EGRESS_ALLOW ?? "" }),
  );
  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startProxy(parseAllowList(process.env.AIEM_EGRESS_ALLOW));
  const stop = () => process.exit(0);
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
