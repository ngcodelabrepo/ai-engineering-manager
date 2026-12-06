import { Module } from "@nestjs/common";
import { AgentsModule } from "../agents/agents.module.js";
import { GatewayModule } from "../gateway/gateway.module.js";
import { GitHubModule } from "../github/github.module.js";
import { ReviewController } from "./review.controller.js";
import { RiskService } from "./risk.service.js";
import { ReviewService } from "./review.service.js";

/** Independent review and quality gates. */
@Module({
  imports: [AgentsModule, GitHubModule, GatewayModule],
  controllers: [ReviewController],
  providers: [ReviewService, RiskService],
  exports: [ReviewService, RiskService],
})
export class ReviewModule {}
