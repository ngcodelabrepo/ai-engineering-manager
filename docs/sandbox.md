# Sandbox Runner

Agent-written code is installed, built and tested in a **sandbox**: one locked-down Docker
container per run on the local Docker daemon (Docker Desktop on a laptop). Code lives in
`apps/api/src/sandbox`; images in `infra/sandbox`.

## Build the images (once, and after changes)

```
pnpm sandbox:images
```

This builds the shared base `aiem/sandbox-base:1` (Node 24+, git, the Agent SDK, the runner and the
unprivileged `sandbox` user), the TypeScript image on top of it (`aiem/sandbox-typescript:1`, adds
pnpm) and `aiem/sandbox-egress:1`. Every language image builds on the base (`BASE_IMAGE` build
argument), so they share the user, the runner and the hardening.

```
pnpm sandbox:images:dart
```

builds the Flutter stable image `aiem/sandbox-dart:1` (about 2 GB; Flutter is pinned by
`FLUTTER_VERSION`). Everything `flutter test` needs is built in, so a run only downloads its own
packages from `pub.dev` through the egress proxy into its home folder.

Override the names with `AIEM_SANDBOX_IMAGE_TYPESCRIPT` / `AIEM_SANDBOX_IMAGE_EGRESS` /
`AIEM_SANDBOX_IMAGE_DART` / `..._PYTHON` / `..._GO`. `pnpm sandbox:images:python` and
`pnpm sandbox:images:go` build the Python and Go images; see [languages.md](languages.md).

## Check it on your machine

```
pnpm --filter @aiem/api test:sandbox
```

It runs the acceptance tests against your Docker: blocked egress, no secrets, timeout kill,
memory/output/process/disk limits and cleanup. The same tests run in CI ("Sandbox runner").

## What a run looks like

```
 internal network (per run, no route out)          default bridge
 ┌──────────────────────────────┐         ┌──────────────────────────┐
 │ sandbox container            │  proxy  │ egress proxy container   │ ──▶ allowed hosts only
 │ uid 10001, read-only root,   │ ──────▶ │ allow-list, logs every   │
 │ no capabilities, /workspace  │         │ attempt                  │
 │ (size-capped tmpfs volume)   │         └──────────────────────────┘
 └──────────────────────────────┘
```

| Control             | Setting                                                                                                                                                                                                                                                                                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Network             | Per-run internal network: no route to the internet, the host or other runs. The only way out is the run's egress proxy (`HTTP(S)_PROXY`).                                                                                                                                                                                                                 |
| Egress allow-list   | The project's language profile decides (TypeScript: `registry.npmjs.org`); per run via `allowHosts` (`host`, `host:port`, `*.suffix`). Loopback, link-local and cloud metadata (169.254.169.254) are never allowed; private addresses only for hosts listed exactly (e.g. `host.docker.internal:3001` for the git proxy), which also stops DNS rebinding. |
| User and filesystem | uid 10001, read-only root, `/workspace` is a tmpfs volume capped at `workspaceMb` (default 2 GB); `/tmp` and `/home/sandbox` are small tmpfs mounts. No host directories are mounted.                                                                                                                                                                     |
| Privileges          | All capabilities dropped, `no-new-privileges`, init process, private IPC.                                                                                                                                                                                                                                                                                 |
| Limits              | Memory (no swap) 2 GB, 2 CPUs, 512 processes, 4096 open files, output 1 MB per stream; all per run.                                                                                                                                                                                                                                                       |
| Timeout             | Default 10 min, ceiling 60 min. At the timeout the whole container is killed (`SIGKILL`).                                                                                                                                                                                                                                                                 |
| Environment         | Never inherited. Only variables the caller lists; names that look like credentials (`*_KEY`, `*_TOKEN`, `*SECRET*`, `DATABASE_URL`, …) and any value containing one of the platform's secret values are refused before anything is created. Run-scoped credentials (MA-10) arrive as short-lived capabilities, not platform secrets.                      |
| Cleanup             | Containers, the network and the volume are removed after every run; `reap()` removes leftovers (label `dev.aiem.sandbox=1`) from crashed processes.                                                                                                                                                                                                       |

## Using it

```ts
const result = await new SandboxRunner().run({
  runId: "run_123",
  command: ["sh", "-c", "pnpm install && pnpm test"],
  files: { "package.json": "…" },
  allowHosts: ["registry.npmjs.org"],
  timeoutMs: 10 * 60_000,
  collect: ["coverage/summary.json"],
});
// result: exitCode, timedOut, oomKilled, stdout, stderr, truncated, egress[], files
```

## Known limits (v1)

- DNS queries from the sandbox go to Docker's embedded resolver; there is no separate DNS
  allow-list yet. Connections still only leave through the proxy.
- Base images are pinned by tag; Dependabot proposes updates. Pin by digest before production.
- Images exist for TypeScript, Flutter/Dart, Python and Go. Python uses Debian's Python 3
  (3.11); a project that needs a newer Python fails its install with pip's or uv's own message.
- The Flutter image runs `flutter test` only (no Android, iOS or desktop toolchains). The Flutter
  SDK is read-only; its lock file and version-check stamp point into `/tmp`.
