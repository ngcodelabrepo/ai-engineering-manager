import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from "@nestjs/common";
import type { User } from "../db/schema.js";
import { CurrentUser, RequirePermission } from "../identity/decorators.js";
import { AutonomyService } from "./autonomy.service.js";
import { MergeService } from "./merge.service.js";

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** Supervised mode: approvers decide every merge, with MFA. */
@Controller("orgs/:orgId")
export class MergeController {
  constructor(
    @Inject(MergeService) private readonly merge: MergeService,
    @Inject(AutonomyService) private readonly autonomy: AutonomyService,
  ) {}

  // ---- MB-8: autonomous mode ------------------------------------------------------------------

  @Get("projects/:projectId/autonomy")
  @RequirePermission("project:read")
  autonomySettings(@Param("orgId") orgId: string, @Param("projectId") projectId: string) {
    return this.autonomy.view(orgId, projectId);
  }

  /** On, off and limits: the owner, with MFA. */
  @Put("projects/:projectId/autonomy")
  @RequirePermission("autonomy:manage")
  configureAutonomy(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.autonomy.configure(orgId, projectId, user.id, {
      enabled: body?.enabled,
      dailyLimit: body?.dailyLimit,
      minEvalScore: body?.minEvalScore,
      evalMaxAgeDays: body?.evalMaxAgeDays,
    });
  }

  /** The kill switch: admins and approvers too, no MFA (stopping is always safe). */
  @Post("projects/:projectId/autonomy/pause")
  @RequirePermission("autonomy:pause")
  @HttpCode(200)
  pauseAutonomy(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.autonomy.pause(orgId, projectId, user.id, text(body?.reason));
  }

  @Post("projects/:projectId/autonomy/resume")
  @RequirePermission("autonomy:manage")
  @HttpCode(200)
  resumeAutonomy(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
  ) {
    return this.autonomy.resume(orgId, projectId, user.id);
  }

  /** The kill switch for every project at once. */
  @Post("autonomy/pause-all")
  @RequirePermission("autonomy:pause")
  @HttpCode(200)
  pauseAllAutonomy(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.autonomy.pauseAll(orgId, user.id, text(body?.reason));
  }

  @Get("merge-requests")
  @RequirePermission("project:read")
  list(@Param("orgId") orgId: string, @Query("status") status?: string) {
    return this.merge.list(orgId, status);
  }

  @Get("ticket-runs/:runId/merge-requests")
  @RequirePermission("project:read")
  forRun(@Param("orgId") orgId: string, @Param("runId") runId: string) {
    return this.merge.forRun(orgId, runId);
  }

  /** Approves this exact commit and merges it (if GitHub's branch protection agrees). */
  @Post("merge-requests/:id/approve")
  @RequirePermission("merge:approve")
  @HttpCode(200)
  approve(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("id") id: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.merge.approve(orgId, id, user.id, text(body?.note));
  }

  @Post("merge-requests/:id/reject")
  @RequirePermission("merge:approve")
  @HttpCode(200)
  reject(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("id") id: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.merge.reject(orgId, id, user.id, text(body?.note));
  }

  /** Tries a refused merge again, e.g. after a person satisfied a protection rule on GitHub. */
  @Post("merge-requests/:id/retry")
  @RequirePermission("merge:approve")
  @HttpCode(200)
  retry(@CurrentUser() user: User, @Param("orgId") orgId: string, @Param("id") id: string) {
    return this.merge.retry(orgId, id, user.id);
  }
}
