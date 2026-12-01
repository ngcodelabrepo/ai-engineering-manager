import { Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { DB, type Db } from "../db/client.js";
import { users, type User } from "../db/schema.js";
import type { Principal } from "./jwt.js";

@Injectable()
export class UsersService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Returns the platform user for an Auth0 subject, creating it on first login. */
  async ensureUser(principal: Principal): Promise<User> {
    const [created] = await this.db
      .insert(users)
      .values({ authSubject: principal.subject, email: principal.email, name: principal.name })
      .onConflictDoNothing({ target: users.authSubject })
      .returning();
    if (created) return created;
    const [existing] = await this.db
      .select()
      .from(users)
      .where(eq(users.authSubject, principal.subject));
    if (!existing) throw new Error("user upsert failed");
    return existing;
  }
}
