import { Body, Controller, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import type { User } from "../db/schema.js";
import { CurrentUser, RequirePermission } from "../identity/decorators.js";
import { ExecutionService } from "./execution.service.js";

/** Agent runs on tickets (spec Part 9). */
@Controller("orgs/:orgId")
export class ExecutionController {
  constructor(@Inject(ExecutionService) private readonly execution: ExecutionService) {}

  @Get("tickets/:ticketId/runs/estimate")
  @RequirePermission("project:read")
  estimate(@Param("orgId") orgId: string, @Param("ticketId") ticketId: string) {
    return this.execution.estimate(orgId, ticketId);
  }

  /** Starts an agent on a ready ticket. 409 confirm_cost when real credits would be used. */
  @Post("tickets/:ticketId/runs")
  @RequirePermission("project:write")
  @HttpCode(202)
  start(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("ticketId") ticketId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.execution.start(orgId, ticketId, user.id, body?.confirm === true);
  }

  @Get("tickets/:ticketId/runs")
  @RequirePermission("project:read")
  list(@Param("orgId") orgId: string, @Param("ticketId") ticketId: string) {
    return this.execution.listForTicket(orgId, ticketId);
  }

  @Get("ticket-runs/:runId")
  @RequirePermission("project:read")
  get(@Param("orgId") orgId: string, @Param("runId") runId: string) {
    return this.execution.get(orgId, runId);
  }

  /** A person takes over a ticket the fix loop escalated. */
  @Post("tickets/:ticketId/unblock")
  @RequirePermission("project:write")
  @HttpCode(200)
  unblock(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("ticketId") ticketId: string,
  ) {
    return this.execution.unblock(orgId, ticketId, user.id);
  }
}
