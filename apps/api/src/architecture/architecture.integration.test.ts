import { Client, Connection } from "@temporalio/client";
import { NativeConnection } from "@temporalio/worker";
import { describe, expect, it } from "vitest";
import { startTestApp } from "../test/test-app.js";
import { createArchitectureWorker } from "../workflows/worker-factory.js";
import { ArchitectureActivitiesService } from "./architecture.activities.js";

// Needs a Temporal server: `pnpm infra:up` locally, the compose service in CI.
const address = process.env.TEMPORAL_ADDRESS;

describe.skipIf(!address)("architecture workflow on a real Temporal server", () => {
  it(
    "runs the whole discussion as a durable workflow and produces a draft",
    { timeout: 180_000 },
    async () => {
      const connection = await Connection.connect({ address: address! });
      const client = new Client({ connection });
      const app = await startTestApp({ temporalClient: client });
      const nativeConnection = await NativeConnection.connect({ address: address! });
      try {
        const owner = await app.token("auth0|owner", { email: "owner@example.com" });
        await app.call("GET", "/me", { token: owner });
        const orgId = (
          await app.call("POST", "/orgs", { token: owner, body: { name: "A", slug: "org-a" } })
        ).body.id;
        const projectId = (
          await app.call("POST", `/orgs/${orgId}/projects`, {
            token: owner,
            body: { name: "Shop" },
          })
        ).body.id;
        const base = `/orgs/${orgId}/projects/${projectId}`;
        await app.call("POST", `${base}/requirements`, {
          token: owner,
          body: { kind: "functional", body: "Customers buy products online" },
        });

        const worker = await createArchitectureWorker({
          connection: nativeConnection,
          namespace: "default",
          activities: app.get(ArchitectureActivitiesService),
        });
        const started = await app.call("POST", `${base}/architecture`, { token: owner });
        expect(started.status).toBe(202);
        expect(started.body).toMatchObject({
          durable: true,
          workflowId: `architecture-${started.body.id}`,
        });

        const handle = client.workflow.getHandle(started.body.workflowId);
        const result = await worker.runUntil(handle.result());
        expect(result).toBe("draft");

        const version = await app.call(
          "GET",
          `/orgs/${orgId}/architecture-versions/${started.body.id}`,
          {
            token: owner,
          },
        );
        expect(version.body.status).toBe("draft");
        expect(version.body.discussion).toHaveLength(8);
      } finally {
        await app.close();
        await nativeConnection.close();
        await connection.close();
      }
    },
  );
});
