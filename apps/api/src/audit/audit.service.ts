import { Inject, Injectable } from "@nestjs/common";
import { and, asc, desc, eq, gt, lt, sql } from "drizzle-orm";
import { DB, type Db } from "../db/client.js";
import { auditEvents, type AuditEventRow } from "./audit.schema.js";
import { GENESIS_HASH, eventHash, type HashedFields } from "./hash.js";

export interface AuditInput {
  orgId?: string | null;
  actor: { type: "user" | "agent_run" | "system"; id: string };
  action: string;
  subject: { type: string; id: string };
  payload?: Record<string, unknown>;
}

export interface VerifyResult {
  ok: boolean;
  checked: number;
  /** First sequence number whose stored hash no longer matches. */
  brokenAt?: number;
  reason?: string;
}

/** Any Drizzle handle that can run queries: the database itself or an open transaction. */
type Executor = Pick<Db, "select" | "insert" | "execute">;

/** Arbitrary constant naming the advisory lock that serialises appends to the chain. */
const CHAIN_LOCK = 774_102_001;

@Injectable()
export class AuditService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * Appends one event. Pass the caller's transaction so the event commits or rolls back
   * together with the change it records. Appends are serialised with a transaction-scoped
   * advisory lock so the chain never forks.
   */
  async append(tx: Executor, input: AuditInput): Promise<AuditEventRow> {
    await tx.execute(sql`select pg_advisory_xact_lock(${CHAIN_LOCK})`);
    const [last] = await tx
      .select({ hash: auditEvents.hash })
      .from(auditEvents)
      .orderBy(desc(auditEvents.seq))
      .limit(1);
    const prevHash = last?.hash ?? GENESIS_HASH;
    const fields: HashedFields = {
      occurredAt: new Date().toISOString(),
      orgId: input.orgId ?? null,
      actorType: input.actor.type,
      actorId: input.actor.id,
      action: input.action,
      subjectType: input.subject.type,
      subjectId: input.subject.id,
      payload: input.payload ?? {},
    };
    const [row] = await tx
      .insert(auditEvents)
      .values({
        occurredAt: new Date(fields.occurredAt),
        orgId: fields.orgId,
        actorType: input.actor.type,
        actorId: fields.actorId,
        action: fields.action,
        subjectType: fields.subjectType,
        subjectId: fields.subjectId,
        payload: input.payload ?? {},
        prevHash,
        hash: eventHash(prevHash, fields),
      })
      .returning();
    return row!;
  }

  /** Newest first, for one organisation. */
  async listForOrg(orgId: string, opts: { before?: number; limit?: number } = {}) {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    return this.db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.orgId, orgId),
          opts.before ? lt(auditEvents.seq, opts.before) : undefined,
        ),
      )
      .orderBy(desc(auditEvents.seq))
      .limit(limit);
  }

  /** Recomputes the whole chain in pages and reports the first row that doesn't match. */
  async verify(pageSize = 1000): Promise<VerifyResult> {
    let prevHash = GENESIS_HASH;
    let lastSeq = 0;
    let checked = 0;
    for (;;) {
      const page = await this.db
        .select()
        .from(auditEvents)
        .where(gt(auditEvents.seq, lastSeq))
        .orderBy(asc(auditEvents.seq))
        .limit(pageSize);
      if (page.length === 0) return { ok: true, checked };
      for (const row of page) {
        if (row.prevHash !== prevHash) {
          return { ok: false, checked, brokenAt: row.seq, reason: "previous hash does not match" };
        }
        const expected = eventHash(prevHash, {
          occurredAt: row.occurredAt.toISOString(),
          orgId: row.orgId,
          actorType: row.actorType,
          actorId: row.actorId,
          action: row.action,
          subjectType: row.subjectType,
          subjectId: row.subjectId,
          payload: row.payload,
        });
        if (expected !== row.hash) {
          return { ok: false, checked, brokenAt: row.seq, reason: "row content was changed" };
        }
        prevHash = row.hash;
        lastSeq = row.seq;
        checked++;
      }
    }
  }
}
