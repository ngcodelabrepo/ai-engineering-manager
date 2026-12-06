import {
  ConflictException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { User } from "../db/schema.js";
import { CurrentUser, RequirePermission } from "../identity/decorators.js";
import {
  isAutonomyMode,
  isProjectStatus,
  isRequirementKind,
  isTechLayer,
  ProjectsService,
} from "./projects.service.js";

type Json = Record<string, unknown> | undefined;

function text(body: Json, field: string, max = 10_000): string {
  const value = body?.[field];
  if (typeof value !== "string" || !value.trim()) {
    throw new UnprocessableEntityException(`${field} is required`);
  }
  if (value.length > max) throw new UnprocessableEntityException(`${field} is too long`);
  return value.trim();
}

function optionalText(body: Json, field: string, max = 10_000): string | undefined {
  return body?.[field] === undefined ? undefined : text(body, field, max);
}

/**
 * MB-8: autonomous mode is switched on and off only through its own settings (owner, MFA, with
 * limits), never through a plain project edit.
 */
function autonomousViaSettings() {
  return new ConflictException({
    code: "use_autonomy_settings",
    message: "Turn autonomous mode on in the project's autonomy settings (owner, with MFA).",
  });
}

@Controller("orgs/:orgId/projects")
export class ProjectsController {
  constructor(@Inject(ProjectsService) private readonly projects: ProjectsService) {}

  @Post()
  @RequirePermission("project:write")
  create(@Param("orgId") orgId: string, @CurrentUser() user: User, @Body() body: Json) {
    const autonomyMode = body?.autonomyMode;
    if (autonomyMode !== undefined && !isAutonomyMode(autonomyMode)) {
      throw new UnprocessableEntityException("autonomyMode is invalid");
    }
    if (autonomyMode === "autonomous") throw autonomousViaSettings();
    return this.projects.create(orgId, user.id, {
      name: text(body, "name", 200),
      description: body?.description === undefined ? undefined : String(body.description),
      autonomyMode,
    });
  }

  @Get()
  @RequirePermission("project:read")
  list(@Param("orgId") orgId: string) {
    return this.projects.list(orgId);
  }

  @Get(":projectId")
  @RequirePermission("project:read")
  get(@Param("orgId") orgId: string, @Param("projectId") projectId: string) {
    return this.projects.get(orgId, projectId);
  }

  @Patch(":projectId")
  @RequirePermission("project:write")
  update(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Body() body: Json,
  ) {
    const { autonomyMode, status } = body ?? {};
    if (autonomyMode !== undefined && !isAutonomyMode(autonomyMode)) {
      throw new UnprocessableEntityException("autonomyMode is invalid");
    }
    if (autonomyMode === "autonomous") throw autonomousViaSettings();
    if (status !== undefined && !isProjectStatus(status)) {
      throw new UnprocessableEntityException("status is invalid");
    }
    const description = body?.description;
    return this.projects.update(orgId, projectId, user.id, {
      name: optionalText(body, "name", 200),
      description: description === undefined ? undefined : String(description),
      autonomyMode,
      status,
    });
  }

  // ---- requirements -----------------------------------------------------------------------

  @Post(":projectId/requirements")
  @RequirePermission("project:write")
  addRequirement(
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @CurrentUser() user: User,
    @Body() body: Json,
  ) {
    const kind = body?.kind;
    if (!isRequirementKind(kind)) {
      throw new UnprocessableEntityException(
        "kind must be functional, non_functional or constraint",
      );
    }
    return this.projects.addRequirement(orgId, projectId, user.id, {
      kind,
      body: text(body, "body"),
    });
  }

  @Get(":projectId/requirements")
  @RequirePermission("project:read")
  listRequirements(@Param("orgId") orgId: string, @Param("projectId") projectId: string) {
    return this.projects.listRequirements(orgId, projectId);
  }

  /** Editing a requirement creates its next version; earlier versions are kept. */
  @Put(":projectId/requirements/:requirementId")
  @RequirePermission("project:write")
  editRequirement(
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("requirementId") requirementId: string,
    @CurrentUser() user: User,
    @Body() body: Json,
  ) {
    const kind = body?.kind;
    if (kind !== undefined && !isRequirementKind(kind)) {
      throw new UnprocessableEntityException("kind is invalid");
    }
    return this.projects.editRequirement(orgId, projectId, requirementId, user.id, {
      body: text(body, "body"),
      kind,
    });
  }

  @Get(":projectId/requirements/:requirementId/history")
  @RequirePermission("project:read")
  requirementHistory(
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("requirementId") requirementId: string,
  ) {
    return this.projects.requirementHistory(orgId, projectId, requirementId);
  }

  // ---- technology preferences -------------------------------------------------------------

  @Put(":projectId/tech-preferences/:layer")
  @RequirePermission("project:write")
  setTechPreference(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("layer") layer: string,
    @Body() body: Json,
  ) {
    if (!isTechLayer(layer)) throw new UnprocessableEntityException("layer is invalid");
    const hard = body?.isHardConstraint;
    if (hard !== undefined && typeof hard !== "boolean") {
      throw new UnprocessableEntityException("isHardConstraint must be a boolean");
    }
    return this.projects.setTechPreference(orgId, projectId, user.id, {
      layer,
      preference: text(body, "preference", 500),
      isHardConstraint: hard ?? false,
    });
  }

  @Get(":projectId/tech-preferences")
  @RequirePermission("project:read")
  listTechPreferences(@Param("orgId") orgId: string, @Param("projectId") projectId: string) {
    return this.projects.listTechPreferences(orgId, projectId);
  }

  // ---- attachments ------------------------------------------------------------------------

  @Post(":projectId/attachments")
  @RequirePermission("project:write")
  createAttachment(
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @CurrentUser() user: User,
    @Body() body: Json,
  ) {
    const size = body?.sizeBytes;
    if (typeof size !== "number" || !Number.isInteger(size)) {
      throw new UnprocessableEntityException("sizeBytes must be an integer");
    }
    return this.projects.createAttachment(orgId, projectId, user.id, {
      fileName: text(body, "fileName", 255),
      contentType: text(body, "contentType", 255),
      sizeBytes: size,
    });
  }

  /** Call after the PUT to the upload URL succeeds; verifies the object and marks it uploaded. */
  @Post(":projectId/attachments/:attachmentId/confirm")
  @RequirePermission("project:write")
  @HttpCode(200)
  confirmAttachment(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("projectId") projectId: string,
    @Param("attachmentId") attachmentId: string,
  ) {
    return this.projects.confirmAttachment(orgId, projectId, attachmentId, user.id);
  }

  @Get(":projectId/attachments")
  @RequirePermission("project:read")
  listAttachments(@Param("orgId") orgId: string, @Param("projectId") projectId: string) {
    return this.projects.listAttachments(orgId, projectId);
  }
}
