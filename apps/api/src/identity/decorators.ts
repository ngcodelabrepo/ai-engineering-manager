import { SetMetadata, createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { Principal } from "./jwt.js";
import type { Permission } from "./roles.js";
import type { User } from "../db/schema.js";

export const IS_PUBLIC = "identity:public";
export const REQUIRED_PERMISSION = "identity:permission";

/** Route needs no login (health checks). Everything else requires a valid Auth0 token. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/**
 * Route needs this permission in the organisation named by the `:orgId` route parameter.
 * Permissions flagged `mfa` in roles.ts also require a multi-factor login.
 */
export const RequirePermission = (permission: Permission) =>
  SetMetadata(REQUIRED_PERMISSION, permission);

export interface AuthedRequest {
  principal?: Principal;
  user?: User;
  headers: Record<string, string | string[] | undefined>;
  params: Record<string, string>;
}

/** The platform user (database row) for the authenticated caller. */
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): User => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.user) throw new Error("CurrentUser used on a route without authentication");
  return req.user;
});
