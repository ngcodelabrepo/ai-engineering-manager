import type { INestApplication } from "@nestjs/common";

/** Body size for JSON requests: agent conversations sent to the gateway can be several MB. */
export const JSON_BODY_LIMIT = "32mb";

/** HTTP setup shared by the server and the test app. */
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix("api/v1");
  // Express adapter: replaces the default 100 kB JSON parser (rawBody stays available).
  const express = app as INestApplication & {
    useBodyParser?: (type: string, options: Record<string, unknown>) => void;
  };
  express.useBodyParser?.("json", { limit: JSON_BODY_LIMIT });
}
