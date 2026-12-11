/** Nest injection tokens for the execution module's dependencies. */
export const SANDBOX_RUNNER = Symbol("SANDBOX_RUNNER");
export const EXECUTION_CONFIG = Symbol("EXECUTION_CONFIG");

export interface ExecutionConfig {
  /**
   * This API's base URL as seen from inside a sandbox (through its egress proxy), e.g.
   * http://host.docker.internal:3001/api/v1. The agent reaches the gateway and the git proxy
   * there, and nothing else of the platform.
   */
  sandboxApiUrl: string;
  /**
   * Hosts a run may reach besides the API. Unset: the language profile's package hosts (MC-1).
   * Set (AIEM_SANDBOX_ALLOW_HOSTS, or [] in tests): exactly these, for every language.
   */
  allowHosts?: string[];
  /** Agent turns per run (each turn is one model call). */
  maxTurns: number;
  timeouts: {
    prepareMs: number;
    agentMs: number;
    testMs: number;
    pushMs: number;
    /** MD-2: the Android build (default 30 minutes). */
    buildMs?: number;
  };
  /** MD-2: days a run's builds are kept (default 14; AIEM_BUILD_RETENTION_DAYS). */
  buildRetentionDays?: number;
  /** MD-2: how often expired builds are removed (default hourly; 0 turns it off). */
  buildCleanupMs?: number;
  /** How often a working run's log is written for the live view (default 1000 ms). */
  liveLogMs?: number;
}

export function executionConfigFromEnv(
  port: number,
  env: NodeJS.ProcessEnv = process.env,
): ExecutionConfig {
  return {
    sandboxApiUrl: env.AIEM_SANDBOX_API_URL ?? `http://host.docker.internal:${port}/api/v1`,
    allowHosts:
      env.AIEM_SANDBOX_ALLOW_HOSTS === undefined
        ? undefined
        : env.AIEM_SANDBOX_ALLOW_HOSTS.split(",")
            .map((h) => h.trim())
            .filter(Boolean),
    maxTurns: Number(env.AIEM_AGENT_MAX_TURNS ?? 60),
    timeouts: {
      prepareMs: 5 * 60_000,
      agentMs: Number(env.AIEM_AGENT_TIMEOUT_MIN ?? 30) * 60_000,
      testMs: 15 * 60_000,
      pushMs: 5 * 60_000,
      buildMs: Number(env.AIEM_BUILD_TIMEOUT_MIN ?? 30) * 60_000,
    },
    buildRetentionDays: Number(env.AIEM_BUILD_RETENTION_DAYS ?? 14),
  };
}
