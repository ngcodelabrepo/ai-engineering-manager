import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from "@nestjs/common";
import type { User } from "../db/schema.js";
import { CurrentUser, RequirePermission } from "../identity/decorators.js";
import { NotificationsService } from "./notifications.service.js";

/** A person's own inbox and settings. Nobody reads anyone else's notifications. */
@Controller()
export class NotificationsController {
  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService) {}

  @Get("me/notifications")
  list(@CurrentUser() user: User, @Query("unread") unread?: string) {
    return this.notifications.list(user.id, unread === "1" || unread === "true");
  }

  @Post("me/notifications/:id/read")
  @HttpCode(200)
  read(@CurrentUser() user: User, @Param("id") id: string) {
    return this.notifications.markRead(user.id, id);
  }

  @Post("me/notifications/read-all")
  @HttpCode(200)
  readAll(@CurrentUser() user: User) {
    return this.notifications.markAllRead(user.id);
  }

  @Get("orgs/:orgId/notification-preferences")
  @RequirePermission("org:read")
  preferences(@CurrentUser() user: User, @Param("orgId") orgId: string) {
    return this.notifications.preferences(user.id, orgId);
  }

  @Put("orgs/:orgId/notification-preferences")
  @RequirePermission("org:read")
  setPreference(
    @CurrentUser() user: User,
    @Param("orgId") orgId: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    return this.notifications.setPreference(user.id, orgId, {
      kind: body?.kind,
      inApp: body?.inApp,
      email: body?.email,
    });
  }
}
