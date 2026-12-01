import { bundleWorkflowCode } from "@temporalio/worker";
import { describe, expect, it } from "vitest";
import { workflowInterceptorModules, workflowsPath } from "../worker.js";

describe("workflow bundle", () => {
  it(
    "bundles workflows and tracing interceptors into Temporal's deterministic sandbox",
    { timeout: 60_000 },
    async () => {
      const { code } = await bundleWorkflowCode({
        workflowsPath: workflowsPath(),
        workflowInterceptorModules,
        logger: {
          log: () => undefined,
          trace: () => undefined,
          debug: () => undefined,
          info: () => undefined,
          warn: () => undefined,
          error: () => undefined,
        },
      });
      expect(code).toContain("sampleWorkflow");
      expect(code.length).toBeGreaterThan(1000);
    },
  );
});
