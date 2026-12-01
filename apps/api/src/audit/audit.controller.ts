import { Controller, Get, Inject, Param, Query } from "@nestjs/common";
import { RequirePermission } from "../identity/decorators.js";
import { AuditService } from "./audit.service.js";

@Controller()
export class AuditController {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  /** Newest first. Page with ?before=<seq of the last event you saw>. */
  @Get("orgs/:orgId/audit")
  @RequirePermission("audit:read")
  async list(
    @Param("orgId") orgId: string,
    @Query("before") before?: string,
    @Query("limit") limit?: string,
  ) {
    return this.audit.listForOrg(orgId, {
      before: before ? Number(before) || undefined : undefined,
      limit: limit ? Number(limit) || undefined : undefined,
    });
  }
}
