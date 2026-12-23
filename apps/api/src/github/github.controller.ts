import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { HttpRequest as Request } from "./http-types.js";
import type { User } from "../db/schema.js";
import { CurrentUser, RequirePermission } from "../identity/decorators.js";
import { isLanguage, LANGUAGES, profileFor } from "../execution/languages.js";
import { CiWorkflowService } from "./ci-workflow.service.js";
import { GitHubService } from "./github.service.js";

/** Public base URL of this API as the caller reached it, e.g. http://127.0.0.1:3001/api/v1. */
export function apiBaseUrl(req: Request): string {
  const configured = process.env.PUBLIC_API_URL;
  if (configured) return configured.replace(/\/$/, "");
  return `${req.protocol}://${req.get("host")}/api/v1`;
}

@Controller("orgs/:orgId")
export class GitHubController {
  constructor(
    @Inject(GitHubService) private readonly github: GitHubService,
    @Inject(CiWorkflowService) private readonly ciWorkflow: CiWorkflowService,
  ) {}

  @Get("github")
  @RequirePermission("org:read")
  overview(@Param("orgId") orgId: string) {
    return this.github.overview(orgId);
  }

  @Post("github/install")
  @RequirePermission("integrations:manage")
  @HttpCode(200)
  install(@CurrentUser() user: User, @Param("orgId") orgId: string) {
    return this.github.installUrl(orgId, user.id);
  }

  /** The web app's Setup URL page forwards GitHub's installation_id and state here. */
  @Post("github/installations")
  @RequirePermission("integrations:manage")
  complete(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    const id = Number(body?.installationId);
    const state = typeof body?.state === "string" ? body.state : "";
    if (!Number.isSafeInteger(id) || id <= 0 || !state) {
      throw new BadRequestException("installationId and state are required");
    }
    return this.github.completeInstall(orgId, user.id, id, state);
  }

  @Get("github/installations/:installationId/repositories")
  @RequirePermission("integrations:manage")
  repositories(@Param("orgId") orgId: string, @Param("installationId") installationId: string) {
    return this.github.listRepositories(orgId, installationId);
  }

  @Get("projects/:projectId/repository")
  @RequirePermission("project:read")
  async getLink(@Param("orgId") orgId: string, @Param("projectId") projectId: string) {
    const link = await this.github.getLink(orgId, projectId);
    if (!link) throw new NotFoundException("This project has no linked repository.");
    const profile = profileFor(link.language);
    return {
      ...link,
      // What runs will use: the recorded language, or TypeScript for a link not yet detected.
      profile: {
        language: profile.language,
        label: profile.label,
        image: profile.image,
        allowHosts: profile.allowHosts,
      },
    };
  }

  @Put("projects/:projectId/repository")
  @RequirePermission("integrations:manage")
  link(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    const repositoryId = Number(body?.repositoryId);
    const installationId = typeof body?.installationId === "string" ? body.installationId : "";
    if (!installationId || !Number.isSafeInteger(repositoryId)) {
      throw new BadRequestException("installationId and repositoryId are required");
    }
    return this.github.link(orgId, projectId, user.id, installationId, repositoryId);
  }

  /**
   * MC-1: overrides the detected language (admins and owners, with MFA: the language decides the
   * sandbox image and which package hosts runs may reach). `{ language: null }` re-detects.
   */
  @Put("projects/:projectId/repository/language")
  @RequirePermission("integrations:manage")
  setLanguage(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    const language = body?.language;
    if (language === null) return this.github.redetectLanguage(orgId, projectId, user.id);
    if (!isLanguage(language)) {
      throw new UnprocessableEntityException(`language must be one of ${LANGUAGES.join(", ")}`);
    }
    return this.github.setLanguage(orgId, projectId, user.id, language);
  }

  /** MD-3: whether the platform's Flutter CI workflow is proposed or installed. */
  @Get("projects/:projectId/repository/ci-workflow")
  @RequirePermission("project:read")
  ciWorkflowStatus(@Param("orgId") orgId: string, @Param("projectId") projectId: string) {
    return this.ciWorkflow.status(orgId, projectId);
  }

  /**
   * MD-3: opens a pull request adding the workflow (admins and owners, with MFA). A repository with
   * its own workflows is refused unless `alongsideExisting` is true; `ios: false` leaves out the
   * macOS job.
   */
  @Post("projects/:projectId/repository/ci-workflow")
  @RequirePermission("integrations:manage")
  proposeCiWorkflow(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.ciWorkflow.propose(orgId, projectId, user.id, {
      ios: body?.ios !== false,
      alongsideExisting: body?.alongsideExisting === true,
    });
  }

  @Delete("projects/:projectId/repository")
  @RequirePermission("integrations:manage")
  unlink(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
  ) {
    return this.github.unlink(orgId, projectId, user.id);
  }

  /**
   * Git credentials for the git proxy. Agents get these per run (MA-10); people can mint one to
   * try the rules. Push tokens may only update branches under ai/.
   */
  @Post("projects/:projectId/repository/git-credentials")
  @RequirePermission("integrations:manage")
  @HttpCode(200)
  credentials(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body() body: Record<string, unknown> | undefined,
    @Req() req: Request,
  ) {
    const mode = body?.mode === "read" ? "read" : "push";
    const pushPrefix = typeof body?.pushPrefix === "string" ? body.pushPrefix : undefined;
    return this.github.mintGitCredentials(
      orgId,
      projectId,
      { mode, subject: user.id, pushPrefix },
      apiBaseUrl(req),
    );
  }
}
