import { Controller, Get, Inject, Param } from "@nestjs/common";
import { RequirePermission } from "../identity/decorators.js";
import { BuildsService } from "./builds.service.js";

/** MD-2: a run's builds and short-lived download links (organisation members only). */
@Controller("orgs/:orgId")
export class BuildsController {
  constructor(@Inject(BuildsService) private readonly builds: BuildsService) {}

  @Get("ticket-runs/:runId/builds")
  @RequirePermission("project:read")
  list(@Param("orgId") orgId: string, @Param("runId") runId: string) {
    return this.builds.list(orgId, runId);
  }

  /** MD-3: files the repository's GitHub Actions runs uploaded for the run's commit. */
  @Get("ticket-runs/:runId/ci-artifacts")
  @RequirePermission("project:read")
  ciArtifacts(@Param("orgId") orgId: string, @Param("runId") runId: string) {
    return this.builds.ciArtifacts(orgId, runId);
  }

  @Get("builds/:artifactId/download")
  @RequirePermission("project:read")
  download(@Param("orgId") orgId: string, @Param("artifactId") artifactId: string) {
    return this.builds.downloadUrl(orgId, artifactId);
  }
}
