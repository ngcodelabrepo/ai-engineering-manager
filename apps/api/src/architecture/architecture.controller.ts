import { Body, Controller, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import type { User } from "../db/schema.js";
import { CurrentUser, RequirePermission } from "../identity/decorators.js";
import { ArchitectureService } from "./architecture.service.js";
import { DecisionBoardService } from "./decision-board.service.js";

@Controller("orgs/:orgId")
export class ArchitectureController {
  constructor(
    @Inject(ArchitectureService) private readonly architecture: ArchitectureService,
    @Inject(DecisionBoardService) private readonly board: DecisionBoardService,
  ) {}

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

  /** Approve a decision with its recommended option, or { selected } for another option. */
  @Post("architecture-versions/:versionId/decisions/:decisionId/approve")
  @RequirePermission("decision:approve")
  @HttpCode(200)
  approveDecision(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("versionId") versionId: string,
    @Param("decisionId") decisionId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    const selected = typeof body?.selected === "string" ? body.selected : undefined;
    return this.board.approve(orgId, versionId, decisionId, user.id, selected);
  }

  @Post("architecture-versions/:versionId/decisions/:decisionId/reject")
  @RequirePermission("decision:approve")
  @HttpCode(200)
  rejectDecision(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("versionId") versionId: string,
    @Param("decisionId") decisionId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.board.reject(
      orgId,
      versionId,
      decisionId,
      user.id,
      typeof body?.note === "string" ? body.note : "",
    );
  }

  /** Final approval: locks the version and writes the ADRs. Every decision must be approved. */
  @Post("architecture-versions/:versionId/approve")
  @RequirePermission("decision:approve")
  @HttpCode(200)
  approveArchitecture(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("versionId") versionId: string,
  ) {
    return this.board.approveArchitecture(orgId, versionId, user.id);
  }

  @Get("architecture-versions/:versionId/adrs")
  @RequirePermission("project:read")
  adrs(@Param("orgId") orgId: string, @Param("versionId") versionId: string) {
    return this.board.listAdrs(orgId, versionId);
  }
}
