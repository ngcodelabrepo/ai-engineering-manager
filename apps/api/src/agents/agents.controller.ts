import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { User } from "../db/schema.js";
import { CurrentUser, RequirePermission } from "../identity/decorators.js";
import { ProjectsService } from "../projects/projects.service.js";
import { AgentsService } from "./agents.service.js";

@Controller("orgs/:orgId")
export class AgentsController {
  constructor(
    @Inject(AgentsService) private readonly agents: AgentsService,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
  ) {}

  /** What the Product Manager agent sees: the project, its latest requirements and preferences. */
  private async analysisInput(orgId: string, projectId: string) {
    const project = await this.projects.get(orgId, projectId);
    const requirements = await this.projects.listRequirements(orgId, projectId);
    if (requirements.length === 0) {
      throw new UnprocessableEntityException(
        "add at least one requirement before running an analysis",
      );
    }
    const preferences = await this.projects.listTechPreferences(orgId, projectId);
    return {
      project: { name: project.name, description: project.description },
      requirements: requirements.map((r) => ({
        id: r.requirementId,
        kind: r.kind,
        version: r.version,
        text: r.body,
      })),
      technologyPreferences: preferences.map((p) => ({
        layer: p.layer,
        preference: p.preference,
        hardConstraint: p.isHardConstraint,
      })),
    };
  }

  /** Worst-case cost of a requirements analysis, and whether real model calls are on. */
  @Get("projects/:projectId/analysis/estimate")
  @RequirePermission("project:read")
  async estimate(@Param("orgId") orgId: string, @Param("projectId") projectId: string) {
    return this.agents.estimate(
      orgId,
      "product_manager",
      await this.analysisInput(orgId, projectId),
    );
  }

  /**
   * Starts the Product Manager agent on the project's requirements. When real model calls are
   * on, the caller must confirm the cost: the first request returns 409 with the estimate.
   */
  @Post("projects/:projectId/analysis")
  @RequirePermission("project:write")
  @HttpCode(202)
  async analyse(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    const input = await this.analysisInput(orgId, projectId);
    const estimate = await this.agents.estimate(orgId, "product_manager", input);
    if (estimate.live && body?.confirm !== true) {
      throw new ConflictException({
        code: "confirm_cost",
        message: `This uses real API credits: up to about US$${(estimate.maxUsdPerAttempt * estimate.maxAttempts).toFixed(2)} on ${estimate.model}. Send confirm: true to continue.`,
        estimate,
      });
    }
    const { run } = await this.agents.start("product_manager", input, {
      orgId,
      projectId,
      userId: user.id,
    });
    return run;
  }

  @Get("projects/:projectId/agent-runs")
  @RequirePermission("project:read")
  list(@Param("orgId") orgId: string, @Param("projectId") projectId: string) {
    return this.agents.listForProject(orgId, projectId);
  }

  @Get("agent-runs/:runId")
  @RequirePermission("project:read")
  get(@Param("orgId") orgId: string, @Param("runId") runId: string) {
    return this.agents.getRun(orgId, runId);
  }
}
