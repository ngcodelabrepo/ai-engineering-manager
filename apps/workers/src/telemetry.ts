// OpenTelemetry SDK v1 to match @temporalio/interceptors-opentelemetry (sdk-trace-base ^1.25).
import { Resource } from "@opentelemetry/resources";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import {
  BatchSpanProcessor,
  ConsoleSpanExporter,
  SimpleSpanProcessor,
  type SpanExporter,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";

export interface Tracing {
  resource: Resource;
  spanProcessor: SpanProcessor;
}

/**
 * Tracing setup shared by the worker and its clients.
 * - `exporter` given (tests): spans go there synchronously.
 * - OTEL_EXPORTER_OTLP_ENDPOINT set: batched OTLP/HTTP export (Grafana Tempo, Jaeger, ...).
 * - OTEL_TRACES_CONSOLE=1: spans printed to stdout for local debugging.
 * - Otherwise spans are created (trace IDs still propagate) but not exported.
 */
export function createTracing(
  serviceName: string,
  options: { exporter?: SpanExporter; env?: NodeJS.ProcessEnv } = {},
): Tracing {
  const env = options.env ?? process.env;
  const resource = new Resource({ [ATTR_SERVICE_NAME]: serviceName });

  let spanProcessor: SpanProcessor;
  if (options.exporter) {
    spanProcessor = new SimpleSpanProcessor(options.exporter);
  } else if (env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    spanProcessor = new BatchSpanProcessor(new OTLPTraceExporter());
  } else if (env.OTEL_TRACES_CONSOLE === "1") {
    spanProcessor = new SimpleSpanProcessor(new ConsoleSpanExporter());
  } else {
    spanProcessor = {
      onStart: () => undefined,
      onEnd: () => undefined,
      forceFlush: async () => undefined,
      shutdown: async () => undefined,
    };
  }
  return { resource, spanProcessor };
}
