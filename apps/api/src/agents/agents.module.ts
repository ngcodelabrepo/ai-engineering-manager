import { Module } from "@nestjs/common";
import { GatewayModule } from "../gateway/gateway.module.js";
import { ModelsModule } from "../models/models.module.js";
import { ProjectsModule } from "../projects/projects.module.js";
import { AgentsController } from "./agents.controller.js";
import { AgentsService } from "./agents.service.js";

/** Agent roles (seeded and versioned on start-up), runs and the reasoning-run executor. */
@Module({
  imports: [ModelsModule, GatewayModule, ProjectsModule],
  controllers: [AgentsController],
  providers: [AgentsService],
  exports: [AgentsService],
})
export class AgentsModule {}
