import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { CurrentUser, RequirePermission } from "../identity/decorators.js";
import type { User } from "../db/schema.js";
import { PlanningService } from "./planning.service.js";

/**
 * Ticket generation (spec Parts 6.9 and 8): only from an approved, locked architecture.
 * Each plan, and every ticket in it, links to the locked architecture version it came from.
 */
@Controller("orgs/:orgId")
export class PlanningController {
  constructor(@Inject(PlanningService) private readonly planning: PlanningService) {}

  @Get("projects/:projectId/plan/estimate")
  @RequirePermission("project:read")
  estimate(@Param("orgId") orgId: string, @Param("projectId") projectId: string) {
    return this.planning.estimate(orgId, projectId);
  }

  /** 409 architecture_not_locked before lock; 409 confirm_cost when real credits would be used. */
  @Post("projects/:projectId/plan")
  @RequirePermission("project:write")
  @HttpCode(202)
  start(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.planning.start(orgId, projectId, user.id, body?.confirm === true);
  }

  @Get("projects/:projectId/plans")
  @RequirePermission("project:read")
  list(@Param("orgId") orgId: string, @Param("projectId") projectId: string) {
    return this.planning.list(orgId, projectId);
  }

  @Get("plans/:planId")
  @RequirePermission("project:read")
  get(@Param("orgId") orgId: string, @Param("planId") planId: string) {
    return this.planning.get(orgId, planId);
  }

  /** Body: { dependsOn: ticket key or id }. 422 dependency_cycle if it would close a cycle. */
  @Post("plans/:planId/tickets/:ticket/dependencies")
  @RequirePermission("project:write")
  @HttpCode(200)
  addDependency(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("planId") planId: string,
    @Param("ticket") ticket: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    const dependsOn = typeof body?.dependsOn === "string" ? body.dependsOn : "";
    return this.planning.addDependency(orgId, planId, ticket, dependsOn, user.id);
  }

  @Delete("plans/:planId/tickets/:ticket/dependencies/:dependsOn")
  @RequirePermission("project:write")
  removeDependency(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("planId") planId: string,
    @Param("ticket") ticket: string,
    @Param("dependsOn") dependsOn: string,
  ) {
    return this.planning.removeDependency(orgId, planId, ticket, dependsOn, user.id);
  }
}
