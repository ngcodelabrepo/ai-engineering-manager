import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import type { User } from "../db/schema.js";
import { CurrentUser, RequirePermission } from "../identity/decorators.js";
import { EvalService } from "./eval.service.js";

/**
 * Evaluation harness. Runs start only by hand: starting one can spend real credits, so it needs
 * the budget permission (owner, with MFA).
 */
@Controller("orgs/:orgId")
export class EvalController {
  constructor(@Inject(EvalService) private readonly evals: EvalService) {}

  @Get("eval-suites")
  @RequirePermission("project:read")
  suites(@Param("orgId") orgId: string) {
    return this.evals.suites(orgId);
  }

  @Post("eval-suites/:suite/project")
  @RequirePermission("project:write")
  @HttpCode(200)
  setUp(@CurrentUser() user: User, @Param("orgId") orgId: string, @Param("suite") suite: string) {
    return this.evals.createSuiteProject(orgId, suite, user.id);
  }

  @Post("evals")
  @RequirePermission("budget:change")
  @HttpCode(202)
  start(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.evals.start(orgId, String(body?.suite ?? ""), user.id, body?.confirm === true);
  }

  @Get("evals")
  @RequirePermission("project:read")
  list(@Param("orgId") orgId: string) {
    return this.evals.list(orgId);
  }

  @Get("evals/:id")
  @RequirePermission("project:read")
  get(@Param("orgId") orgId: string, @Param("id") id: string) {
    return this.evals.get(orgId, id);
  }

  @Get("eval-scores")
  @RequirePermission("project:read")
  scores(@Param("orgId") orgId: string, @Query("suite") suite?: string) {
    return this.evals.scores(orgId, suite);
  }

  @Get("eval-alerts")
  @RequirePermission("project:read")
  alerts(@Param("orgId") orgId: string) {
    return this.evals.alerts(orgId);
  }

  @Post("eval-scores/:id/acknowledge")
  @RequirePermission("models:manage")
  @HttpCode(200)
  acknowledge(@CurrentUser() user: User, @Param("orgId") orgId: string, @Param("id") id: string) {
    return this.evals.acknowledge(orgId, id, user.id);
  }
}
