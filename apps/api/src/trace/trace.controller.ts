import { Controller, Get, Inject, Param } from "@nestjs/common";
import { RequirePermission } from "../identity/decorators.js";
import { TraceService } from "./trace.service.js";

/** Read-only: the ticket trace and a run's live log. */
@Controller("orgs/:orgId")
export class TraceController {
  constructor(@Inject(TraceService) private readonly trace: TraceService) {}

  @Get("tickets/:ticketId/trace")
  @RequirePermission("project:read")
  ticket(@Param("orgId") orgId: string, @Param("ticketId") ticketId: string) {
    return this.trace.ticket(orgId, ticketId);
  }

  @Get("ticket-runs/:runId/log")
  @RequirePermission("project:read")
  log(@Param("orgId") orgId: string, @Param("runId") runId: string) {
    return this.trace.log(orgId, runId);
  }
}
