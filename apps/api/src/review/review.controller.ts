import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
} from "@nestjs/common";
import type { User } from "../db/schema.js";
import type { BudgetLimits } from "../gateway/budget.js";
import { BUDGET_LIMITS, GatewayService } from "../gateway/gateway.service.js";
import { CurrentUser, RequirePermission } from "../identity/decorators.js";
import type { GatePolicy } from "./gates.js";
import { RiskService } from "./risk.service.js";
import { ReviewService } from "./review.service.js";

const text = (v: unknown) => (typeof v === "string" ? v : "");

@Controller("orgs/:orgId")
export class ReviewController {
  constructor(
    @Inject(ReviewService) private readonly review: ReviewService,
    @Inject(GatewayService) private readonly gateway: GatewayService,
    @Inject(BUDGET_LIMITS) private readonly limits: BudgetLimits,
    @Inject(RiskService) private readonly riskService: RiskService,
  ) {}

  @Get("ticket-runs/:runId/reviews")
  @RequirePermission("project:read")
  list(@Param("orgId") orgId: string, @Param("runId") runId: string) {
    return this.review.list(orgId, runId);
  }

  /** Another review round (e.g. after fixes). 409 confirm_cost when real credits would be used. */
  @Post("ticket-runs/:runId/reviews")
  @RequirePermission("project:write")
  @HttpCode(202)
  request(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("runId") runId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    if (this.gateway.live && body?.confirm !== true) {
      throw new ConflictException({
        code: "confirm_cost",
        message: `A review uses real API credits: at most US$${this.limits.perRunUsd.toFixed(2)}. Send confirm: true to continue.`,
      });
    }
    return this.review.request(orgId, runId, user.id);
  }

  /** Quality gates now, and whether the pull request may merge. */
  @Get("ticket-runs/:runId/merge-readiness")
  @RequirePermission("project:read")
  readiness(@Param("orgId") orgId: string, @Param("runId") runId: string) {
    return this.review.mergeReadiness(orgId, runId);
  }

  /** Marks a non-blocking comment as fixed. */
  @Post("review-comments/:commentId/resolve")
  @RequirePermission("project:write")
  @HttpCode(200)
  resolve(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("commentId") commentId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.review.closeComment(orgId, commentId, user.id, "resolved", text(body?.note));
  }

  /** Accepts a blocking comment without a fix. Approvers only, with MFA, with a reason. */
  @Post("review-comments/:commentId/waive")
  @RequirePermission("merge:approve")
  @HttpCode(200)
  waive(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("commentId") commentId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.review.closeComment(orgId, commentId, user.id, "waived", text(body?.note));
  }

  /** MB-7: the project's change-risk rules (the platform defaults unless changed). */
  @Get("projects/:projectId/risk-rules")
  @RequirePermission("project:read")
  riskRules(@Param("projectId") projectId: string) {
    return this.riskService.rules(projectId);
  }

  /**
   * Replaces the rules ({ rules }), or goes back to the defaults ({ reset: true }). What counts as
   * low risk decides what may merge on its own (MB-8): approvers, with MFA.
   */
  @Put("projects/:projectId/risk-rules")
  @RequirePermission("merge:approve")
  setRiskRules(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.riskService.setRules(
      orgId,
      projectId,
      user.id,
      body?.reset === true ? null : (body?.rules ?? {}),
    );
  }

  /** MB-7: the run's change risk at its current commit. */
  @Get("ticket-runs/:runId/risk")
  @RequirePermission("project:read")
  runRisk(@Param("orgId") orgId: string, @Param("runId") runId: string) {
    return this.review.runRisk(orgId, runId);
  }

  @Get("projects/:projectId/quality-gates")
  @RequirePermission("project:read")
  policy(@Param("projectId") projectId: string) {
    return this.review.policy(projectId);
  }

  /** Changing what blocks merging is as sensitive as merging: approvers, with MFA. */
  @Put("projects/:projectId/quality-gates")
  @RequirePermission("merge:approve")
  setPolicy(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.review.setPolicy(orgId, projectId, user.id, {
      blockingSeverities: Array.isArray(body?.blockingSeverities)
        ? (body.blockingSeverities as GatePolicy["blockingSeverities"])
        : undefined,
      ciChecks: body?.ciChecks === "advisory" ? "advisory" : "required",
      ignoredChecks: Array.isArray(body?.ignoredChecks)
        ? (body.ignoredChecks as string[])
        : undefined,
      maxFixCycles: typeof body?.maxFixCycles === "number" ? body.maxFixCycles : undefined,
      qa: body?.qa === "off" ? "off" : "required",
      analysis:
        body?.analysis === "required" || body?.analysis === "advisory" || body?.analysis === "off"
          ? body.analysis
          : undefined,
      build:
        body?.build === "required" || body?.build === "advisory" || body?.build === "off"
          ? body.build
          : undefined,
    });
  }
}
