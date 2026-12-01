import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC, REQUIRED_PERMISSION, type AuthedRequest } from "./decorators.js";
import { TokenError, type JwtVerifier } from "./jwt.js";
import { OrgsService } from "./orgs.service.js";
import { requiresMfa, roleHas, type Permission } from "./roles.js";
import { JWT_VERIFIER } from "./tokens.js";
import { UsersService } from "./users.service.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Global guard, deny by default:
 * 1. every route needs a valid Auth0 bearer token unless marked @Public();
 * 2. the caller is provisioned as a platform user on first request;
 * 3. routes marked @RequirePermission() check the caller's role in `:orgId`, and require a
 *    multi-factor login for approval-type permissions.
 */
@Injectable()
export class IdentityGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(JWT_VERIFIER) private readonly verifier: JwtVerifier,
    @Inject(UsersService) private readonly usersService: UsersService,
    @Inject(OrgsService) private readonly orgs: OrgsService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization;
    const match = typeof header === "string" ? /^Bearer (.+)$/i.exec(header) : null;
    if (!match) throw new UnauthorizedException({ code: "unauthenticated" });

    try {
      req.principal = await this.verifier.verify(match[1]!);
    } catch (err) {
      if (err instanceof TokenError) throw new UnauthorizedException({ code: "invalid_token" });
      throw err;
    }
    req.user = await this.usersService.ensureUser(req.principal);

    const permission = this.reflector.getAllAndOverride<Permission | undefined>(
      REQUIRED_PERMISSION,
      targets,
    );
    if (!permission) return true;

    const orgId = req.params.orgId;
    if (!orgId || !UUID.test(orgId)) throw new ForbiddenException({ code: "forbidden" });
    const role = await this.orgs.roleOf(orgId, req.user.id);
    if (!role || !roleHas(role, permission)) {
      throw new ForbiddenException({ code: "forbidden", permission });
    }
    if (requiresMfa(permission) && !req.principal.amr.includes("mfa")) {
      throw new ForbiddenException({ code: "mfa_required", permission });
    }
    return true;
  }
}
