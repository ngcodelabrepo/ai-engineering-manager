import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Put,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { User } from "../db/schema.js";
import { CurrentUser, RequirePermission } from "../identity/decorators.js";
import { EFFORTS, ModelsService, type Effort, type Tier } from "./models.service.js";

function parseTier(value: string): Tier {
  const n = Number(value);
  if (n === 1 || n === 2 || n === 3 || n === 4) return n;
  throw new UnprocessableEntityException("tier must be 1, 2, 3 or 4");
}

@Controller()
export class ModelsController {
  constructor(@Inject(ModelsService) private readonly models: ModelsService) {}

  /** The model registry: providers, IDs, context windows, prices and capabilities. */
  @Get("models")
  list() {
    return this.models.listModels();
  }

  /** Effective policy per tier for this organisation (override or platform default). */
  @Get("orgs/:orgId/tier-policies")
  @RequirePermission("org:read")
  policies(@Param("orgId") orgId: string) {
    return this.models.effectivePolicies(orgId);
  }

  @Put("orgs/:orgId/tier-policies/:tier")
  @RequirePermission("models:manage")
  setPolicy(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("tier") tier: string,
    @Body() body: Record<string, unknown>,
  ) {
    const models = body?.models;
    const effort = body?.effort;
    if (!Array.isArray(models) || !models.every((m) => typeof m === "string")) {
      throw new UnprocessableEntityException(
        'models must be a list like ["anthropic/claude-opus-5-5"]',
      );
    }
    if (typeof effort !== "string" || !EFFORTS.includes(effort as Effort)) {
      throw new UnprocessableEntityException("effort must be low, medium, high or max");
    }
    return this.models.setOrgPolicy(orgId, user.id, parseTier(tier), {
      models: models as string[],
      effort: effort as Effort,
    });
  }

  @Delete("orgs/:orgId/tier-policies/:tier")
  @RequirePermission("models:manage")
  resetPolicy(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("tier") tier: string,
  ) {
    return this.models.resetOrgPolicy(orgId, user.id, parseTier(tier));
  }
}
