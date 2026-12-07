/**
 * What may enter a sandbox's environment (MA-9 acceptance: no secrets in the container).
 * The environment is never inherited: it is built only from names the caller lists, every name
 * that looks like a credential is refused, and no value may contain a platform secret.
 */

export class SandboxEnvError extends Error {}

const SECRET_SEGMENTS = new Set([
  "KEY",
  "KEYS",
  "TOKEN",
  "TOKENS",
  "SECRET",
  "SECRETS",
  "PASSWORD",
  "PASSWD",
  "PASS",
  "PASSPHRASE",
  "CREDENTIAL",
  "CREDENTIALS",
  "CREDS",
  "PRIVATE",
  "AUTH",
  "COOKIE",
  "SESSION",
  "SIGNATURE",
  "DSN",
  "CERT",
  "PEM",
]);
const SECRET_SUFFIXES = ["KEY", "TOKEN", "SECRET", "PASSWORD"];

/**
 * Does this variable name look like a credential? Matches whole name segments, so
 * any *_API_KEY, GH_TOKEN, APIKEY and DATABASE_URL do, and GIT_AUTHOR_NAME does not.
 */
export function isSecretName(name: string): boolean {
  const upper = name.toUpperCase();
  if (/(^|_)(DATABASE|REDIS|POSTGRES|MONGO|AMQP)(_[A-Z]+)*_URL$/.test(upper)) return true;
  return upper
    .split(/_+/)
    .filter(Boolean)
    .some(
      (seg) =>
        SECRET_SEGMENTS.has(seg) ||
        SECRET_SUFFIXES.some((x) => seg.length > x.length && seg.endsWith(x)),
    );
}

/** Set by the runner itself; callers cannot override them. */
const RESERVED = new Set([
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "http_proxy",
  "https_proxy",
  "NO_PROXY",
  "no_proxy",
  "ALL_PROXY",
  "NODE_USE_ENV_PROXY",
  "HOME",
  "PATH",
  "NODE_OPTIONS",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
]);

/** Values of this process's credential-like variables: none may appear inside a sandbox. */
export function platformSecretValues(env: NodeJS.ProcessEnv = process.env): string[] {
  return Object.entries(env)
    .filter(([name, value]) => isSecretName(name) && typeof value === "string" && value.length >= 8)
    .map(([, value]) => value!);
}

const LOOPBACK = "localhost,127.0.0.1,::1";

export function buildSandboxEnv(
  requested: Record<string, string>,
  secretValues: string[],
  proxyUrl: string,
): string[] {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(requested)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name))
      throw new SandboxEnvError(`invalid variable name: ${name}`);
    if (RESERVED.has(name)) throw new SandboxEnvError(`${name} is set by the sandbox runner`);
    if (isSecretName(name)) {
      throw new SandboxEnvError(
        `${name} looks like a credential; credentials never enter a sandbox environment`,
      );
    }
    if (typeof value !== "string" || value.length > 8192 || value.includes("\0")) {
      throw new SandboxEnvError(`invalid value for ${name}`);
    }
    if (secretValues.some((s) => value.includes(s))) {
      throw new SandboxEnvError(`${name} contains a platform secret`);
    }
    out[name] = value;
  }
  Object.assign(out, {
    HOME: "/home/sandbox",
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    // Loopback is the sandbox's own network namespace: test runners (flutter test, for one) talk
    // to their own processes there. Everything else still goes through the proxy.
    NO_PROXY: LOOPBACK,
    no_proxy: LOOPBACK,
    // Node's own fetch honours the proxy variables only with this (Node 24+).
    NODE_USE_ENV_PROXY: "1",
    npm_config_proxy: proxyUrl,
    npm_config_https_proxy: proxyUrl,
  });
  return Object.entries(out).map(([k, v]) => `${k}=${v}`);
}
