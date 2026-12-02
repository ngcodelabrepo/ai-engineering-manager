import { Body, Controller, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import type { User } from "../db/schema.js";
import { CurrentUser, RequirePermission } from "../identity/decorators.js";
import { ArchitectureService } from "./architecture.service.js";

@Controller("orgs/:orgId")
export class ArchitectureController {
  constructor(@Inject(ArchitectureService) private readonly architecture: ArchitectureService) {}

  @Get("projects/:projectId/architecture/estimate")
  @RequirePermission("project:read")
  estimate(@Param("orgId") orgId: string, @Param("projectId") projectId: string) {
    return this.architecture.estimate(orgId, projectId);
  }

  /**
   * Starts the architecture discussion. With real model calls on, the first request returns
   * 409 confirm_cost with the worst-case total; send { confirm: true } to start.
   */
  @Post("projects/:projectId/architecture")
  @RequirePermission("project:write")
  @HttpCode(202)
  start(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.architecture.start(orgId, projectId, user.id, body?.confirm === true);
  }

  @Get("projects/:projectId/architecture")
  @RequirePermission("project:read")
  list(@Param("orgId") orgId: string, @Param("projectId") projectId: string) {
    return this.architecture.list(orgId, projectId);
  }

  @Get("architecture-versions/:versionId")
  @RequirePermission("project:read")
  get(@Param("orgId") orgId: string, @Param("versionId") versionId: string) {
    return this.architecture.get(orgId, versionId);
  }
}
