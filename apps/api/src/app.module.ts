import { Module } from "@nestjs/common";
import { HealthController } from "./health/health.controller.js";

/**
 * Root module. Feature modules (identity, projects, audit, ...) are added
 * ticket by ticket, each owning its own schema (plan doc, Section 2).
 */
@Module({
  controllers: [HealthController],
})
export class AppModule {}
