/** Temporal connection settings, read from the environment (see .env.example). */
export interface TemporalConfig {
  address: string;
  namespace: string;
}

export function temporalConfig(env: NodeJS.ProcessEnv = process.env): TemporalConfig {
  return {
    address: env.TEMPORAL_ADDRESS ?? "127.0.0.1:7233",
    namespace: env.TEMPORAL_NAMESPACE ?? "default",
  };
}
