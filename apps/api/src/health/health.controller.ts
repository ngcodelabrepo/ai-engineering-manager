import { Controller, Get } from "@nestjs/common";
import { AUTONOMY_MODES } from "@aiem/shared";

export interface HealthResponse {
  status: "ok";
  service: "api";
  autonomyModes: readonly string[];
}

@Controller("health")
export class HealthController {
  @Get()
  check(): HealthResponse {
    return { status: "ok", service: "api", autonomyModes: AUTONOMY_MODES };
  }
}
