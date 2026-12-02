import { Module } from "@nestjs/common";
import { ProjectsModule } from "../projects/projects.module.js";
import { GitProxyController } from "./git-proxy.controller.js";
import { GitHubController } from "./github.controller.js";
import { GitHubService } from "./github.service.js";
import { WebhooksController } from "./webhooks.controller.js";

/** GitHub App integration and the git proxy (spec Part 16). */
@Module({
  imports: [ProjectsModule],
  controllers: [GitHubController, WebhooksController, GitProxyController],
  providers: [GitHubService],
  exports: [GitHubService],
})
export class GitHubModule {}
