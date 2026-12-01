import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { describe, expect, it } from "vitest";
import { createTracing } from "./telemetry.js";

describe("createTracing", () => {
  it("sets the service name on the resource", () => {
    const tracing = createTracing("aiem-workers", { env: {} });
    expect(tracing.resource.attributes["service.name"]).toBe("aiem-workers");
  });

  it("uses a synchronous processor when an exporter is injected", () => {
    const tracing = createTracing("t", { exporter: new InMemorySpanExporter(), env: {} });
    expect(tracing.spanProcessor).toBeInstanceOf(SimpleSpanProcessor);
  });

  it("does not export anything by default", async () => {
    const tracing = createTracing("t", { env: {} });
    await expect(tracing.spanProcessor.forceFlush()).resolves.toBeUndefined();
  });
});
