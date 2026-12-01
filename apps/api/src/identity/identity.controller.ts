import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { User } from "../db/schema.js";
import { CurrentUser, RequirePermission } from "./decorators.js";
import { OrgsService } from "./orgs.service.js";
import { isRole } from "./roles.js";

function str(value: unknown, field: string): string {
  if (typeof value !== "string") throw new UnprocessableEntityException(`${field} is required`);
  return value;
}

@Controller()
export class IdentityController {
  constructor(@Inject(OrgsService) private readonly orgs: OrgsService) {}

  /** The signed-in user and the organisations they belong to. */
  @Get("me")
  async me(@CurrentUser() user: User) {
    return {
      user: { id: user.id, email: user.email, name: user.name },
      organizations: await this.orgs.listForUser(user.id),
    };
  }

  @Post("orgs")
  async createOrg(@CurrentUser() user: User, @Body() body: Record<string, unknown>) {
    return this.orgs.create(user.id, {
      name: str(body?.name, "name"),
      slug: str(body?.slug, "slug"),
    });
  }

  @Get("orgs/:orgId/members")
  @RequirePermission("org:read")
  async members(@Param("orgId") orgId: string) {
    return this.orgs.members(orgId);
  }

  /** Add a member (by email) or change their role. */
  @Put("orgs/:orgId/members")
  @RequirePermission("org:manage_members")
  async setMember(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Body() body: Record<string, unknown>,
  ) {
    const role = body?.role;
    if (!isRole(role))
      throw new UnprocessableEntityException("role must be owner, admin, approver or viewer");
    return this.orgs.setRole(orgId, str(body?.email, "email"), role, user.id);
  }

  @Delete("orgs/:orgId/members/:userId")
  @RequirePermission("org:manage_members")
  @HttpCode(204)
  async removeMember(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Param("userId") userId: string,
  ) {
    await this.orgs.remove(orgId, userId, user.id);
  }
}
