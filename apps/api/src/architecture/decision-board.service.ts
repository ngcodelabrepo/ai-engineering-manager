import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { users } from "../db/schema.js";
import {
  adrs,
  architectureVersions,
  decisionOptions,
  decisions,
  type ArchitectureVersionRow,
} from "./architecture.schema.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Decision Board (spec Parts 6.7 and 6.8): the owner reviews each decision, approves it (with
 * the recommended or another option) or rejects it, then approves the whole architecture,
 * which locks it and writes Architecture Decision Records. AI output is never an approval:
 * every approval carries the deciding person (enforced by a database check too).
 */
@Injectable()
export class DecisionBoardService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private async editableVersion(
    tx: Tx,
    orgId: string,
    versionId: string,
  ): Promise<ArchitectureVersionRow> {
    const [version] = await tx
      .select()
      .from(architectureVersions)
      .where(and(eq(architectureVersions.orgId, orgId), eq(architectureVersions.id, versionId)))
      .for("update");
    if (!version) throw new NotFoundException("architecture version not found");
    if (version.status === "approved" || version.status === "superseded") {
      throw new ConflictException({
        code: "locked",
        message: "This architecture is approved and locked.",
      });
    }
    if (version.status !== "draft") {
      throw new ConflictException({
        code: "not_ready",
        message: `This architecture is ${version.status}.`,
      });
    }
    return version;
  }

  /** Approves a decision with the recommended option, or with another of its options. */
  async approve(
    orgId: string,
    versionId: string,
    decisionId: string,
    userId: string,
    selected?: string,
  ) {
    return this.db.transaction(async (tx) => {
      await this.editableVersion(tx, orgId, versionId);
      const [decision] = await tx
        .select()
        .from(decisions)
        .where(and(eq(decisions.versionId, versionId), eq(decisions.id, decisionId)));
      if (!decision) throw new NotFoundException("decision not found");
      const options = await tx
        .select()
        .from(decisionOptions)
        .where(eq(decisionOptions.decisionId, decisionId));
      const choice = selected?.trim() || decision.recommended;
      const match = options.find((o) => o.technology.toLowerCase() === choice.toLowerCase());
      if (!match) {
        throw new UnprocessableEntityException(
          `choose one of this decision's options: ${options.map((o) => o.technology).join(", ")}`,
        );
      }
      if (
        decision.source === "user" &&
        match.technology.toLowerCase() !== decision.recommended.toLowerCase()
      ) {
        throw new UnprocessableEntityException(
          "This choice was fixed as a hard constraint. Change the project's technology preference instead.",
        );
      }
      const changed = decision.selected !== null && decision.selected !== match.technology;
      const [row] = await tx
        .update(decisions)
        .set({
          status: "approved",
          selected: match.technology,
          note: null,
          decidedBy: userId,
          decidedAt: sql`now()`,
        })
        .where(eq(decisions.id, decisionId))
        .returning();

      // Decisions that depend on this one need another look when the choice differs from what
      // they were made against (the AI recommendation, or an earlier approval).
      const reopened: string[] = [];
      if (changed || match.technology !== decision.recommended) {
        const dependents = await tx
          .select()
          .from(decisions)
          .where(
            and(
              eq(decisions.versionId, versionId),
              ne(decisions.id, decisionId),
              eq(decisions.source, "ai"),
              sql`${decision.category} = any(${decisions.dependsOn})`,
            ),
          );
        for (const d of dependents) {
          await tx
            .update(decisions)
            .set({
              status: "proposed",
              decidedBy: null,
              decidedAt: null,
              note: `Re-check: ${decision.category} is now ${match.technology} (was recommended: ${decision.recommended}).`,
            })
            .where(eq(decisions.id, d.id));
          reopened.push(d.category);
        }
      }
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "decision.approved",
        subject: { type: "decision", id: decisionId },
        payload: {
          versionId,
          category: decision.category,
          selected: match.technology,
          recommended: decision.recommended,
          source: decision.source,
          reopened,
        },
      });
      return { ...row!, reopened };
    });
  }

  async reject(orgId: string, versionId: string, decisionId: string, userId: string, note: string) {
    if (!note.trim()) throw new UnprocessableEntityException("say why the decision is rejected");
    return this.db.transaction(async (tx) => {
      await this.editableVersion(tx, orgId, versionId);
      const [current] = await tx
        .select({ source: decisions.source })
        .from(decisions)
        .where(and(eq(decisions.versionId, versionId), eq(decisions.id, decisionId)));
      if (!current) throw new NotFoundException("decision not found");
      if (current.source === "user") {
        throw new UnprocessableEntityException(
          "This choice was fixed as a hard constraint. Change the project's technology preference instead.",
        );
      }
      const [row] = await tx
        .update(decisions)
        .set({
          status: "rejected",
          selected: null,
          note: note.trim(),
          decidedBy: userId,
          decidedAt: sql`now()`,
        })
        .where(and(eq(decisions.versionId, versionId), eq(decisions.id, decisionId)))
        .returning();
      if (!row) throw new NotFoundException("decision not found");
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "decision.rejected",
        subject: { type: "decision", id: decisionId },
        payload: { versionId, category: row.category, note: row.note },
      });
      return row;
    });
  }

  /**
   * Approves the whole architecture once every decision is approved: locks this version,
   * supersedes the previously approved one, and writes one ADR per decision.
   */
  async approveArchitecture(orgId: string, versionId: string, userId: string) {
    return this.db.transaction(async (tx) => {
      const version = await this.editableVersion(tx, orgId, versionId);
      const rows = await tx
        .select()
        .from(decisions)
        .where(eq(decisions.versionId, versionId))
        .orderBy(asc(decisions.createdAt), asc(decisions.id));
      if (rows.length === 0)
        throw new ConflictException({ code: "empty", message: "There are no decisions." });
      const pending = rows.filter((d) => d.status !== "approved");
      if (pending.length) {
        throw new ConflictException({
          code: "decisions_pending",
          message: "Approve every decision first.",
          pending: pending.map((d) => ({ id: d.id, category: d.category, status: d.status })),
        });
      }
      await tx
        .update(architectureVersions)
        .set({ status: "superseded" })
        .where(
          and(
            eq(architectureVersions.projectId, version.projectId),
            eq(architectureVersions.status, "approved"),
          ),
        );
      const [locked] = await tx
        .update(architectureVersions)
        .set({ status: "approved", lockedAt: sql`now()`, approvedBy: userId })
        .where(eq(architectureVersions.id, versionId))
        .returning();

      const [approver] = await tx
        .select({ email: users.email, name: users.name })
        .from(users)
        .where(eq(users.id, userId));
      const date = new Date().toISOString().slice(0, 10);
      for (const [i, d] of rows.entries()) {
        const options = await tx
          .select()
          .from(decisionOptions)
          .where(eq(decisionOptions.decisionId, d.id))
          .orderBy(asc(decisionOptions.position));
        await tx.insert(adrs).values({
          versionId,
          decisionId: d.id,
          number: i + 1,
          title: d.title,
          body: adrMarkdown({
            number: i + 1,
            date,
            versionNumber: version.number,
            approver: approver?.email ?? approver?.name ?? userId,
            decision: d,
            options,
          }),
        });
      }
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "architecture.approved",
        subject: { type: "architecture_version", id: versionId },
        payload: { projectId: version.projectId, number: version.number, decisions: rows.length },
      });
      return locked!;
    });
  }

  listAdrs(orgId: string, versionId: string) {
    return this.db
      .select({
        id: adrs.id,
        number: adrs.number,
        title: adrs.title,
        body: adrs.body,
        decisionId: adrs.decisionId,
      })
      .from(adrs)
      .innerJoin(architectureVersions, eq(architectureVersions.id, adrs.versionId))
      .where(and(eq(architectureVersions.orgId, orgId), eq(adrs.versionId, versionId)))
      .orderBy(asc(adrs.number));
  }

  /** The approved, locked architecture for a project: the source of truth for planning. */
  async lockedVersion(orgId: string, projectId: string): Promise<ArchitectureVersionRow | null> {
    const [row] = await this.db
      .select()
      .from(architectureVersions)
      .where(
        and(
          eq(architectureVersions.orgId, orgId),
          eq(architectureVersions.projectId, projectId),
          eq(architectureVersions.status, "approved"),
        ),
      );
    return row ?? null;
  }
}

type DecisionRow = typeof decisions.$inferSelect;
type OptionRow = typeof decisionOptions.$inferSelect;

/** One ADR, generated from the approved decision (no model call). */
export function adrMarkdown(a: {
  number: number;
  date: string;
  versionNumber: number;
  approver: string;
  decision: DecisionRow;
  options: OptionRow[];
}): string {
  const d = a.decision;
  const chosen = a.options.find((o) => o.technology === d.selected);
  const others = a.options.filter((o) => o.technology !== d.selected);
  const list = (items: string[]) =>
    items.length ? items.map((x) => `- ${x}`).join("\n") : "- None recorded";
  const who =
    d.source === "user"
      ? "Fixed by the project owner as a hard constraint."
      : d.selected === d.recommended
        ? "Recommended by the architecture team and approved by the owner."
        : `The architecture team recommended ${d.recommended}; the owner chose ${d.selected}.`;
  return [
    `# ADR-${a.number}: ${d.title}`,
    "",
    `- Status: Accepted (${a.date}), architecture version ${a.versionNumber}`,
    `- Approved by: ${a.approver}`,
    `- Category: ${d.category}`,
    "",
    "## Context",
    "",
    d.context,
    "",
    "## Decision",
    "",
    `Use **${d.selected}**. ${who}`,
    "",
    d.rationale,
    "",
    "## Alternatives considered",
    "",
    others.length
      ? others.map((o) => `- **${o.technology}**: ${o.summary}`).join("\n")
      : "- None (single option)",
    "",
    "## Consequences",
    "",
    "Positive:",
    "",
    list(chosen?.advantages ?? []),
    "",
    "Negative:",
    "",
    list(chosen?.disadvantages ?? []),
    "",
    chosen
      ? [
          `- Scalability: ${chosen.scalability}`,
          `- Performance: ${chosen.performance}`,
          `- Security: ${chosen.security}`,
          `- Operational complexity: ${chosen.operationalComplexity}`,
          `- Cost: ${chosen.cost}`,
          `- Compatibility: ${chosen.compatibility}`,
        ].join("\n")
      : "",
    "",
  ].join("\n");
}
