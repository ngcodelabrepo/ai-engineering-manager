import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import type { User } from "../db/schema.js";
import { CurrentUser, RequirePermission } from "../identity/decorators.js";
import { MergeService } from "./merge.service.js";

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** Supervised mode: approvers decide every merge, with MFA. */
@Controller("orgs/:orgId")
export class MergeController {
  constructor(@Inject(MergeService) private readonly merge: MergeService) {}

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
