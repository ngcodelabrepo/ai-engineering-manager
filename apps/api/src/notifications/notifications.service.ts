import { BadRequestException, Inject, Injectable, Logger } from "@nestjs/common";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { DB, type Db } from "../db/client.js";
import { memberships, organizations, users } from "../db/schema.js";
import { ROLE_PERMISSIONS, type Permission, type Role } from "../identity/roles.js";
import { MAILER, type Mailer } from "./mailer.js";
import {
  NOTIFICATION_KINDS,
  notifications,
  preferences,
  type NotificationKind,
  type NotificationRow,
} from "./notifications.schema.js";
import { redact } from "./redact.js";

/** Who is told: the members whose role can act on the event. */
export const KIND_PERMISSION: Record<NotificationKind, Permission> = {
  merge_approval: "merge:approve",
  escalation: "project:write",
  run_failed: "project:write",
  eval_regression: "models:manage",
  budget_threshold: "budget:change",
  auto_merged: "merge:approve",
};

/** Email by default for what needs a person; failed runs only in the inbox (they retry). */
export const DEFAULT_EMAIL: Record<NotificationKind, boolean> = {
  merge_approval: true,
  escalation: true,
  eval_regression: true,
  run_failed: false,
  budget_threshold: true,
  // MB-8: a change merged without a person; on by default while trust is being built.
  auto_merged: true,
};

export const KIND_LABEL: Record<NotificationKind, string> = {
  merge_approval: "A merge needs approval",
  escalation: "A ticket was escalated",
  eval_regression: "An evaluation score dropped",
  run_failed: "An agent run failed",
  budget_threshold: "Spending reached a budget threshold",
  auto_merged: "A change merged on its own (autonomous mode)",
};

export const WEB_BASE_URL = Symbol("WEB_BASE_URL");

export interface NotifyInput {
  orgId: string;
  kind: NotificationKind;
  title: string;
  body: string;
  /** Web path, e.g. /orgs/<id>/approvals. */
  link: string;
  subject: { type: string; id: string };
}

/**
 * Notifications (MB-1). Callers describe an event; this decides who hears about it (by role),
 * stores one inbox entry per person (never twice for the same event), and emails those who
 * want email. Text is masked for anything credential-like and capped. Never throws into the
 * caller's flow: a failure to notify must not fail a run or a merge.
 */
@Injectable()
export class NotificationsService {
  private readonly log = new Logger("Notifications");
  /** Email being sent (tests await it). */
  last: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(WEB_BASE_URL) private readonly webBaseUrl: string,
  ) {}

  async notify(input: NotifyInput): Promise<number> {
    try {
      return await this.deliver(input);
    } catch (err) {
      this.log.error(`notify ${input.kind} failed: ${String(err)}`);
      return 0;
    }
  }

  private async deliver(input: NotifyInput): Promise<number> {
    const roles = (Object.keys(ROLE_PERMISSIONS) as Role[]).filter((r) =>
      ROLE_PERMISSIONS[r].includes(KIND_PERMISSION[input.kind]),
    );
    const members = await this.db
      .select({ userId: users.id, email: users.email })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.orgId, input.orgId), inArray(memberships.role, roles)));
    if (!members.length) return 0;
    const prefs = await this.db
      .select()
      .from(preferences)
      .where(
        and(
          eq(preferences.orgId, input.orgId),
          eq(preferences.kind, input.kind),
          inArray(
            preferences.userId,
            members.map((m) => m.userId),
          ),
        ),
      );
    const choice = (userId: string) => {
      const p = prefs.find((x) => x.userId === userId);
      return { inApp: p?.inApp ?? true, email: p?.email ?? DEFAULT_EMAIL[input.kind] };
    };
    const wanted = members.filter((m) => choice(m.userId).inApp || choice(m.userId).email);
    if (!wanted.length) return 0;
    const title = redact(input.title, 160);
    const body = redact(input.body, 500);
    const rows = await this.db
      .insert(notifications)
      .values(
        wanted.map((m) => ({
          orgId: input.orgId,
          userId: m.userId,
          kind: input.kind,
          title,
          body,
          link: input.link,
          inbox: choice(m.userId).inApp,
          subjectType: input.subject.type,
          subjectId: input.subject.id,
        })),
      )
      .onConflictDoNothing()
      .returning();
    const toEmail = rows.flatMap((row) => {
      const m = wanted.find((w) => w.userId === row.userId)!;
      return choice(row.userId).email && m.email ? [{ row, email: m.email }] : [];
    });
    if (toEmail.length) {
      this.last = this.email(input.orgId, toEmail).catch((err: unknown) =>
        this.log.error(`email failed: ${String(err)}`),
      );
    }
    return rows.length;
  }

  private async email(orgId: string, items: { row: NotificationRow; email: string }[]) {
    if (!this.mailer.configured) return;
    const [org] = await this.db
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, orgId));
    for (const { row, email } of items) {
      try {
        await this.mailer.send({
          to: email,
          subject: `[AIEM] ${row.title}`,
          text: [
            row.title,
            "",
            row.body,
            "",
            `Open: ${this.webBaseUrl}${row.link}`,
            "",
            `You get this because your role in ${org?.name ?? "your organisation"} can act on it.`,
            `Email settings: ${this.webBaseUrl}/notifications`,
          ].join("\n"),
        });
        await this.db
          .update(notifications)
          .set({ emailedAt: new Date() })
          .where(eq(notifications.id, row.id));
      } catch (err) {
        await this.db
          .update(notifications)
          .set({ emailError: String(err instanceof Error ? err.message : err).slice(0, 300) })
          .where(eq(notifications.id, row.id));
      }
    }
  }

  // ---- the person's own inbox ----------------------------------------------------------------

  async list(userId: string, unreadOnly: boolean) {
    const where = and(
      eq(notifications.userId, userId),
      eq(notifications.inbox, true),
      unreadOnly ? isNull(notifications.readAt) : undefined,
    );
    const items = await this.db
      .select({
        id: notifications.id,
        orgId: notifications.orgId,
        orgName: organizations.name,
        kind: notifications.kind,
        title: notifications.title,
        body: notifications.body,
        link: notifications.link,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .innerJoin(organizations, eq(organizations.id, notifications.orgId))
      .where(where)
      .orderBy(desc(notifications.createdAt))
      .limit(100);
    const [unread] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, userId),
          eq(notifications.inbox, true),
          isNull(notifications.readAt),
        ),
      );
    return { unread: Number(unread?.n ?? 0), items };
  }

  async markRead(userId: string, id: string) {
    const [row] = await this.db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(notifications.id, id),
          eq(notifications.userId, userId),
          isNull(notifications.readAt),
        ),
      )
      .returning({ id: notifications.id });
    return { updated: row ? 1 : 0 };
  }

  async markAllRead(userId: string) {
    const rows = await this.db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    return { updated: rows.length };
  }

  /** Every kind with this person's choice in this organisation (or the default). */
  async preferences(userId: string, orgId: string) {
    const rows = await this.db
      .select()
      .from(preferences)
      .where(and(eq(preferences.userId, userId), eq(preferences.orgId, orgId)));
    return {
      emailConfigured: this.mailer.configured,
      kinds: NOTIFICATION_KINDS.map((kind) => {
        const p = rows.find((r) => r.kind === kind);
        return {
          kind,
          label: KIND_LABEL[kind],
          inApp: p?.inApp ?? true,
          email: p?.email ?? DEFAULT_EMAIL[kind],
          custom: Boolean(p),
        };
      }),
    };
  }

  async setPreference(
    userId: string,
    orgId: string,
    input: { kind: unknown; inApp: unknown; email: unknown },
  ) {
    const kind = input.kind as NotificationKind;
    if (!NOTIFICATION_KINDS.includes(kind)) {
      throw new BadRequestException({
        code: "unknown_kind",
        message: "Unknown notification kind.",
      });
    }
    if (typeof input.inApp !== "boolean" || typeof input.email !== "boolean") {
      throw new BadRequestException({
        code: "invalid",
        message: "inApp and email must be true or false.",
      });
    }
    await this.db
      .insert(preferences)
      .values({ userId, orgId, kind, inApp: input.inApp, email: input.email })
      .onConflictDoUpdate({
        target: [preferences.userId, preferences.orgId, preferences.kind],
        set: { inApp: input.inApp, email: input.email, updatedAt: new Date() },
      });
    return this.preferences(userId, orgId);
  }
}
