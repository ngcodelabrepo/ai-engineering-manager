import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { and, eq, sql } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { memberships, organizations, users, type Organization } from "../db/schema.js";
import type { Role } from "./roles.js";

export interface MemberView {
  userId: string;
  email: string | null;
  name: string | null;
  role: Role;
}

const SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;

@Injectable()
export class OrgsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Creates an organisation with the caller as its first owner, in one transaction. */
  async create(ownerId: string, input: { name: string; slug: string }): Promise<Organization> {
    if (!input.name.trim()) throw new UnprocessableEntityException("name is required");
    if (!SLUG.test(input.slug)) {
      throw new UnprocessableEntityException(
        "slug must be 2-63 characters: lowercase letters, digits and hyphens",
      );
    }
    return this.db.transaction(async (tx) => {
      const [taken] = await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.slug, input.slug));
      if (taken) throw new ConflictException("slug already in use");
      const [org] = await tx
        .insert(organizations)
        .values({ name: input.name.trim(), slug: input.slug })
        .returning();
      await tx.insert(memberships).values({ orgId: org!.id, userId: ownerId, role: "owner" });
      await this.audit.append(tx, {
        orgId: org!.id,
        actor: { type: "user", id: ownerId },
        action: "org.created",
        subject: { type: "organization", id: org!.id },
        payload: { name: org!.name, slug: org!.slug },
      });
      return org!;
    });
  }

  async roleOf(orgId: string, userId: string): Promise<Role | undefined> {
    const [row] = await this.db
      .select({ role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)));
    return row?.role;
  }

  async listForUser(userId: string): Promise<Array<Organization & { role: Role }>> {
    const rows = await this.db
      .select({ org: organizations, role: memberships.role })
      .from(memberships)
      .innerJoin(organizations, eq(organizations.id, memberships.orgId))
      .where(eq(memberships.userId, userId));
    return rows.map((r) => ({ ...r.org, role: r.role }));
  }

  async members(orgId: string): Promise<MemberView[]> {
    return this.db
      .select({ userId: users.id, email: users.email, name: users.name, role: memberships.role })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.orgId, orgId))
      .orderBy(users.email);
  }

  /**
   * Adds an existing platform user (they must have logged in once) by email, or changes the
   * role of a current member. An organisation can never be left without an owner.
   */
  async setRole(orgId: string, email: string, role: Role, actorId: string): Promise<MemberView> {
    return this.db.transaction(async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.email, email));
      if (!user) throw new NotFoundException("no user with that email has signed in yet");

      const [current] = await tx
        .select({ role: memberships.role })
        .from(memberships)
        .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, user.id)))
        .for("update");

      if (current?.role === "owner" && role !== "owner") {
        await this.assertAnotherOwner(tx, orgId, user.id);
      }
      await tx
        .insert(memberships)
        .values({ orgId, userId: user.id, role })
        .onConflictDoUpdate({ target: [memberships.orgId, memberships.userId], set: { role } });
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: actorId },
        action: current ? "member.role_changed" : "member.added",
        subject: { type: "user", id: user.id },
        payload: { email: user.email, role, previousRole: current?.role ?? null },
      });
      return { userId: user.id, email: user.email, name: user.name, role };
    });
  }

  async remove(orgId: string, userId: string, actorId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [current] = await tx
        .select({ role: memberships.role })
        .from(memberships)
        .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)))
        .for("update");
      if (!current) throw new NotFoundException("not a member");
      if (current.role === "owner") await this.assertAnotherOwner(tx, orgId, userId);
      await tx
        .delete(memberships)
        .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)));
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: actorId },
        action: "member.removed",
        subject: { type: "user", id: userId },
        payload: { previousRole: current.role },
      });
    });
  }

  private async assertAnotherOwner(tx: Pick<Db, "select">, orgId: string, exceptUserId: string) {
    const [row] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(memberships)
      .where(
        and(
          eq(memberships.orgId, orgId),
          eq(memberships.role, "owner"),
          sql`${memberships.userId} <> ${exceptUserId}`,
        ),
      );
    if (!row || row.n === 0) {
      throw new ConflictException("an organisation must keep at least one owner");
    }
  }
}
