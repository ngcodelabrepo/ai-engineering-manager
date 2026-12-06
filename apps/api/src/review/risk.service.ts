import { createHash } from "node:crypto";
import { BadRequestException, Inject, Injectable, Logger } from "@nestjs/common";
import { and, desc, eq } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import type { TicketRunRow } from "../execution/execution.schema.js";
import { GitHubService } from "../github/github.service.js";
import { tickets } from "../planning/planning.schema.js";
import { riskAssessments, riskPolicies, type RiskAssessmentRow } from "./review.schema.js";
import {
  DEFAULT_RISK_RULES,
  classifyRisk,
  validateRiskRules,
  type ChangedFile,
  type RiskRules,
} from "./risk.js";

/**
 * Change risk (MB-7). Assesses a run's pull request at its current commit with the project's
 * rules, from GitHub's list of changed files and line counts (falling back to the files the
 * agent reported when GitHub cannot be reached). One assessment per commit and rules version.
 */
@Injectable()
export class RiskService {
  private readonly log = new Logger("Risk");

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(GitHubService) private readonly github: GitHubService,
  ) {}

  async rules(projectId: string): Promise<{ rules: RiskRules; custom: boolean }> {
    const [row] = await this.db
      .select()
      .from(riskPolicies)
      .where(eq(riskPolicies.projectId, projectId));
    return row ? { rules: row.rules, custom: true } : { rules: DEFAULT_RISK_RULES, custom: false };
  }

  /** Replaces the project's rules; `null` goes back to the platform defaults. Audited. */
  async setRules(orgId: string, projectId: string, userId: string, input: unknown | null) {
    let rules: RiskRules | null = null;
    if (input !== null) {
      try {
        rules = validateRiskRules(input);
      } catch (err) {
        throw new BadRequestException({
          code: "invalid_risk_rules",
          message: (err as Error).message,
        });
      }
    }
    await this.db.transaction(async (tx) => {
      if (rules) {
        await tx
          .insert(riskPolicies)
          .values({ projectId, orgId, rules, updatedBy: userId })
          .onConflictDoUpdate({
            target: riskPolicies.projectId,
            set: { rules, updatedBy: userId, updatedAt: new Date() },
          });
      } else {
        await tx.delete(riskPolicies).where(eq(riskPolicies.projectId, projectId));
      }
      await this.audit.append(tx, {
        orgId,
        actor: { type: "user", id: userId },
        action: "risk.rules_changed",
        subject: { type: "project", id: projectId },
        payload: rules ? { rules } : { reset: true },
      });
    });
    return this.rules(projectId);
  }

  /** The run's risk at its current commit; computed once per commit and rules version. */
  async assess(run: TicketRunRow): Promise<RiskAssessmentRow | null> {
    if (!run.prNumber || !run.headSha) return null;
    const { rules } = await this.rules(run.projectId);
    const rulesHash = createHash("sha256").update(JSON.stringify(rules)).digest("hex").slice(0, 16);
    const [known] = await this.db
      .select()
      .from(riskAssessments)
      .where(
        and(
          eq(riskAssessments.ticketRunId, run.id),
          eq(riskAssessments.headSha, run.headSha),
          eq(riskAssessments.rulesHash, rulesHash),
        ),
      );
    if (known) return known;

    const [ticket] = await this.db
      .select({ complexity: tickets.complexity })
      .from(tickets)
      .where(eq(tickets.id, run.ticketId));
    let files: ChangedFile[];
    let note: string | null = null;
    const repo = await this.github.repoRef(run.orgId, run.projectId);
    try {
      if (!repo) throw new Error("no usable repository link");
      files = (await this.github.client.pullRequestFiles(repo, run.prNumber)).map((f) => ({
        path: f.path,
        additions: f.additions,
        deletions: f.deletions,
      }));
    } catch (err) {
      // Paths the agent reported; without line counts only the file count is judged.
      files = (run.changedFiles ?? []).map((path) => ({ path, additions: null, deletions: null }));
      note = `Line counts unavailable (${err instanceof Error ? err.message : String(err)}); judged on file names only.`;
      this.log.warn(`risk for run ${run.id}: ${note}`);
    }
    const r = classifyRisk(files, ticket?.complexity ?? "medium", rules);
    const [row] = await this.db
      .insert(riskAssessments)
      .values({
        orgId: run.orgId,
        ticketRunId: run.id,
        headSha: run.headSha,
        rulesHash,
        level: r.level,
        reasons: r.reasons,
        files: r.files,
        linesChanged: r.linesChanged,
        note: note?.slice(0, 500) ?? null,
      })
      .onConflictDoNothing()
      .returning();
    if (row) return row;
    const [raced] = await this.db
      .select()
      .from(riskAssessments)
      .where(
        and(
          eq(riskAssessments.ticketRunId, run.id),
          eq(riskAssessments.headSha, run.headSha),
          eq(riskAssessments.rulesHash, rulesHash),
        ),
      );
    return raced ?? null;
  }

  /** The newest assessment of a run (any commit). */
  async latest(runId: string): Promise<RiskAssessmentRow | null> {
    const [row] = await this.db
      .select()
      .from(riskAssessments)
      .where(eq(riskAssessments.ticketRunId, runId))
      .orderBy(desc(riskAssessments.createdAt))
      .limit(1);
    return row ?? null;
  }
}
