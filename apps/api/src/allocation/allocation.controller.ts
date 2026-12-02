import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  UnprocessableEntityException,
} from "@nestjs/common";
import { RequirePermission } from "../identity/decorators.js";
import { AllocationService } from "./allocation.service.js";
import {
  RESPONSIBILITIES,
  type AllocationInput,
  type Complexity,
  type Responsibility,
} from "./rules.js";

const COMPLEXITIES: readonly Complexity[] = ["low", "medium", "high"];

function parseInput(body: Record<string, unknown> | undefined): AllocationInput {
  const r = body?.responsibility;
  if (typeof r !== "string" || !(r in RESPONSIBILITIES)) {
    throw new UnprocessableEntityException(
      `responsibility must be one of: ${Object.keys(RESPONSIBILITIES).join(", ")}`,
    );
  }
  const c = body?.complexity;
  if (c !== undefined && !COMPLEXITIES.includes(c as Complexity)) {
    throw new UnprocessableEntityException("complexity must be low, medium or high");
  }
  const tier = body?.implementerTier;
  if (tier !== undefined && ![1, 2, 3, 4].includes(tier as number)) {
    throw new UnprocessableEntityException("implementerTier must be 1-4");
  }
  const attempt = body?.attempt;
  if (
    attempt !== undefined &&
    (!Number.isInteger(attempt) || (attempt as number) < 1 || (attempt as number) > 10)
  ) {
    throw new UnprocessableEntityException("attempt must be an integer from 1 to 10");
  }
  return {
    responsibility: r as Responsibility,
    complexity: c as Complexity | undefined,
    securitySensitive: body?.securitySensitive === true,
    criticalPath: body?.criticalPath === true,
    implementerTier: tier as AllocationInput["implementerTier"],
    attempt: attempt as number | undefined,
  };
}

@Controller("orgs/:orgId/allocations")
export class AllocationController {
  constructor(@Inject(AllocationService) private readonly allocation: AllocationService) {}

  /** What the platform would choose for this work, with reasons. Stores nothing. */
  @Post("preview")
  @RequirePermission("org:read")
  preview(@Param("orgId") orgId: string, @Body() body: Record<string, unknown>) {
    return this.allocation.preview(orgId, parseInput(body));
  }

  /** Recent stored decisions, newest first. */
  @Get()
  @RequirePermission("audit:read")
  recent(@Param("orgId") orgId: string, @Query("limit") limit?: string) {
    return this.allocation.recent(orgId, limit ? Number(limit) || 50 : 50);
  }
}
