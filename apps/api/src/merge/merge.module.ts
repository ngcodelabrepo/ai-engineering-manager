import { Module } from "@nestjs/common";
import { GitHubModule } from "../github/github.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { PlanningModule } from "../planning/planning.module.js";
import { ReviewModule } from "../review/review.module.js";
import { MergeController } from "./merge.controller.js";
import { AutonomyService } from "./autonomy.service.js";
import { MergeService } from "./merge.service.js";

/** The only path from an agent's pull request to the default branch. */
@Module({
  imports: [GitHubModule, ReviewModule, PlanningModule, NotificationsModule],
  controllers: [MergeController],
  providers: [MergeService, AutonomyService],
  exports: [MergeService, AutonomyService],
})
export class MergeModule {}
