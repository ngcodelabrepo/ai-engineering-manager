import { Module } from "@nestjs/common";
import type { Client } from "@temporalio/client";
import { AgentsModule } from "../agents/agents.module.js";
import { TEMPORAL_CLIENT } from "../core.module.js";
import { GatewayModule } from "../gateway/gateway.module.js";
import { ProjectsModule } from "../projects/projects.module.js";
import { ArchitectureActivitiesService } from "./architecture.activities.js";
import { ArchitectureController } from "./architecture.controller.js";
import { ArchitectureService } from "./architecture.service.js";
import { DecisionBoardService } from "./decision-board.service.js";
import { InProcessRunner, TemporalRunner, WORKFLOW_RUNNER } from "./runner.js";

/** Architecture discussion: versions, decisions, options and the bounded agent debate. */
@Module({
  imports: [AgentsModule, ProjectsModule, GatewayModule],
  controllers: [ArchitectureController],
  providers: [
    ArchitectureService,
    ArchitectureActivitiesService,
    DecisionBoardService,
    {
      provide: WORKFLOW_RUNNER,
      inject: [TEMPORAL_CLIENT, ArchitectureActivitiesService],
      useFactory: (client: Client | null, activities: ArchitectureActivitiesService) =>
        client ? new TemporalRunner(client) : new InProcessRunner(activities),
    },
  ],
  exports: [
    ArchitectureService,
    ArchitectureActivitiesService,
    DecisionBoardService,
    WORKFLOW_RUNNER,
  ],
})
export class ArchitectureModule {}
