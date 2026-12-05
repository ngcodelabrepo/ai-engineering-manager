import { Module } from "@nestjs/common";
import { ExecutionModule } from "../execution/execution.module.js";
import { GatewayModule } from "../gateway/gateway.module.js";
import { GitHubModule } from "../github/github.module.js";
import { MergeModule } from "../merge/merge.module.js";
import { ModelsModule } from "../models/models.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { ProjectsModule } from "../projects/projects.module.js";
import { ReviewModule } from "../review/review.module.js";
import { EvalController } from "./eval.controller.js";
import { EvalService } from "./eval.service.js";

/** Evaluation harness (MA-14): manual suite runs, scores per role and model, regression alerts. */
@Module({
  imports: [
    ExecutionModule,
    GatewayModule,
    GitHubModule,
    MergeModule,
    ModelsModule,
    NotificationsModule,
    ProjectsModule,
    ReviewModule,
  ],
  controllers: [EvalController],
  providers: [EvalService],
  exports: [EvalService],
})
export class EvalModule {}
