import { Module } from "@nestjs/common";
import type { Client } from "@temporalio/client";
import { AgentsModule } from "../agents/agents.module.js";
import { ArchitectureModule } from "../architecture/architecture.module.js";
import { TEMPORAL_CLIENT } from "../core.module.js";
import { GatewayModule } from "../gateway/gateway.module.js";
import { ProjectsModule } from "../projects/projects.module.js";
import { PlanningActivitiesService } from "./planning.activities.js";
import { PlanningController } from "./planning.controller.js";
import { PlanningService } from "./planning.service.js";
import { InProcessPlanningRunner, PLANNING_RUNNER, TemporalPlanningRunner } from "./runner.js";

/** Planning: milestones, epics and tickets from a locked architecture (spec Part 8). */
@Module({
  imports: [ArchitectureModule, AgentsModule, ProjectsModule, GatewayModule],
  controllers: [PlanningController],
  providers: [
    PlanningService,
    PlanningActivitiesService,
    {
      provide: PLANNING_RUNNER,
      inject: [TEMPORAL_CLIENT, PlanningActivitiesService],
      useFactory: (client: Client | null, activities: PlanningActivitiesService) =>
        client ? new TemporalPlanningRunner(client) : new InProcessPlanningRunner(activities),
    },
  ],
  exports: [PlanningService, PlanningActivitiesService, PLANNING_RUNNER],
})
export class PlanningModule {}
