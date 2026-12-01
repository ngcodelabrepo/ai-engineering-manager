import { Controller, Get } from "@nestjs/common";
import { AUTONOMY_MODES } from "@aiem/shared";
import { Public } from "../identity/decorators.js";

export interface HealthResponse {
  status: "ok";
  service: "api";
  autonomyModes: readonly string[];
}

@Controller("health")
export class HealthController {
  @Public()
  @Get()
  check(): HealthResponse {
    return { status: "ok", service: "api", autonomyModes: AUTONOMY_MODES };
  }
}
