import { NotificationsModule } from "../notifications/notifications.module.js";
import { Module } from "@nestjs/common";
import type { Client } from "@temporalio/client";
import { TEMPORAL_CLIENT } from "../core.module.js";
import { GatewayModule } from "../gateway/gateway.module.js";
import { GitHubModule } from "../github/github.module.js";
import { ModelsModule } from "../models/models.module.js";
import { ReviewModule } from "../review/review.module.js";
import { BuildsController } from "./builds.controller.js";
import { BuildsService } from "./builds.service.js";
import { ExecutionActivitiesService } from "./execution.activities.js";
import { ExecutionController } from "./execution.controller.js";
import { ExecutionService } from "./execution.service.js";
import { InProcessTicketRunner, TemporalTicketRunner, TICKET_RUNNER } from "./runner.js";

/** Ticket runs: agents implementing tickets in sandboxes and opening pull requests. */
@Module({
  imports: [GatewayModule, GitHubModule, ModelsModule, ReviewModule, NotificationsModule],
  controllers: [ExecutionController, BuildsController],
  providers: [
    ExecutionService,
    BuildsService,
    ExecutionActivitiesService,
    {
      provide: TICKET_RUNNER,
      inject: [TEMPORAL_CLIENT, ExecutionActivitiesService],
      useFactory: (client: Client | null, activities: ExecutionActivitiesService) =>
        client ? new TemporalTicketRunner(client) : new InProcessTicketRunner(activities),
    },
  ],
  exports: [ExecutionService, ExecutionActivitiesService, BuildsService, TICKET_RUNNER],
})
export class ExecutionModule {}
