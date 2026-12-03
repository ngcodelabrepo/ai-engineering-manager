import { Module } from "@nestjs/common";
import { GitHubModule } from "../github/github.module.js";
import { PlanningModule } from "../planning/planning.module.js";
import { ReviewModule } from "../review/review.module.js";
import { MergeController } from "./merge.controller.js";
import { MergeService } from "./merge.service.js";

/** The only path from an agent's pull request to the default branch. */
@Module({
  imports: [GitHubModule, ReviewModule, PlanningModule],
  controllers: [MergeController],
  providers: [MergeService],
  exports: [MergeService],
})
export class MergeModule {}
