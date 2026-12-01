import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { IdentityController } from "./identity.controller.js";
import { IdentityGuard } from "./identity.guard.js";
import { OrgsService } from "./orgs.service.js";
import { UsersService } from "./users.service.js";

/**
 * Identity: users, organisations, memberships and the global deny-by-default guard.
 * Expects DB and JWT_VERIFIER providers from the root module.
 */
@Module({
  controllers: [IdentityController],
  providers: [UsersService, OrgsService, { provide: APP_GUARD, useClass: IdentityGuard }],
  exports: [OrgsService],
})
export class IdentityModule {}
