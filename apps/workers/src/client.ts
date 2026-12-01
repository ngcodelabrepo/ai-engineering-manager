import { Client, Connection } from "@temporalio/client";
import { OpenTelemetryWorkflowClientInterceptor } from "@temporalio/interceptors-opentelemetry";
import type { TemporalConfig } from "./temporal/config.js";

/**
 * Temporal client with trace propagation, so a span started by the caller (later: the API)
 * continues through the workflow and its activities.
 */
export async function createClient(config: TemporalConfig): Promise<Client> {
  const connection = await Connection.connect({ address: config.address });
  return new Client({
    connection,
    namespace: config.namespace,
    interceptors: { workflow: [new OpenTelemetryWorkflowClientInterceptor()] },
  });
}
