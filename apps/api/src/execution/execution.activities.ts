import { Inject, Injectable, Logger } from "@nestjs/common";
import { and, eq, sql } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { DB, type Db } from "../db/client.js";
import { modelInvocations } from "../gateway/gateway.schema.js";
import { GatewayService } from "../gateway/gateway.service.js";
import { RUN_TOKENS, RunTokens } from "../gateway/run-token.js";
import { GitHubService } from "../github/github.service.js";
import { modelRef, ModelsService } from "../models/models.service.js";
import { tickets } from "../planning/planning.schema.js";
import { ReviewService } from "../review/review.service.js";
import { SandboxRunner, type ExecResult, type SandboxSession } from "../sandbox/runner.js";
import { EXECUTION_CONFIG, SANDBOX_RUNNER, type ExecutionConfig } from "./config.js";
import { ticketRuns, type TicketRunRow } from "./execution.schema.js";
import { detectTestCommand, prBody, resultLine, tail } from "./steps.js";

export type { TicketRunInput } from "./types.js";
import type { TicketRunInput } from "./types.js";

/** Stops a run with a reason a person can act on. */
class RunFailure extends Error {
  constructor(
    message: string,
    readonly status: "failed" | "timed_out" = "failed",
  ) {
    super(message);
  }
}

const LOG_CAP = 60_000;

/**
 * One ticket run in one sandbox (MA-10): clone the linked repository through the git proxy,
 * let the agent implement the ticket, run the project's tests ourselves (the agent's claim is
 * not enough), push the ai/ branch and open a pull request. Model calls go through the gateway
 * with this run's token, so the run and ticket budgets apply to every one of them.
 */
@Injectable()
export class ExecutionActivitiesService {
  private readonly log = new Logger("TicketRun");

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(GitHubService) private readonly github: GitHubService,
    @Inject(GatewayService) private readonly gateway: GatewayService,
    @Inject(ModelsService) private readonly models: ModelsService,
    @Inject(RUN_TOKENS) private readonly runTokens: RunTokens,
    @Inject(SANDBOX_RUNNER) private readonly sandbox: SandboxRunner,
    @Inject(EXECUTION_CONFIG) private readonly config: ExecutionConfig,
    @Inject(ReviewService) private readonly review: ReviewService,
  ) {}

  private async update(id: string, values: Partial<typeof ticketRuns.$inferInsert>) {
    await this.db.update(ticketRuns).set(values).where(eq(ticketRuns.id, id));
  }

  async executeRun(input: TicketRunInput): Promise<TicketRunRow["status"]> {
    const [run] = await this.db
      .select()
      .from(ticketRuns)
      .where(and(eq(ticketRuns.orgId, input.orgId), eq(ticketRuns.id, input.runId)));
    if (!run) throw new Error("ticket run not found");
    if (run.status !== "queued") return run.status; // retried activity: already handled

    const [ticket] = await this.db.select().from(tickets).where(eq(tickets.id, run.ticketId));
    if (!ticket) throw new Error("ticket not found");
    let log = "";
    const note = (text: string) => {
      log = tail(log + text + "\n", LOG_CAP);
    };
    let session: SandboxSession | undefined;

    try {
      await this.update(run.id, { status: "preparing", startedAt: new Date() });
      const allocation = await this.allocation(run);
      const apiUrl = this.config.sandboxApiUrl.replace(/\/$/, "");
      const apiHost = new URL(apiUrl).host;
      const gatewayToken = await this.runTokens.mint(
        {
          orgId: run.orgId,
          runId: run.id,
          ticketId: run.ticketId,
          models: allocation.models,
          effort: allocation.effort,
        },
        Math.ceil((this.config.timeouts.agentMs + this.config.timeouts.testMs) / 1000) + 600,
      );
      const git = await this.github.mintGitCredentials(
        run.orgId,
        run.projectId,
        {
          mode: "push",
          subject: run.id,
          actorType: "agent_run",
          pushPrefix: `refs/heads/${run.branch.slice(0, run.branch.lastIndexOf("/") + 1)}`,
          ttlSeconds: 2 * 60 * 60,
        },
        apiUrl,
      );
      const link = await this.github.getLink(run.orgId, run.projectId);

      session = await this.sandbox.open({
        runId: run.id,
        allowHosts: [...this.config.allowHosts, apiHost],
        env: { GIT_TERMINAL_PROMPT: "0", AIEM_RUN_ID: run.id },
      });
      await session.writeSecret("git-token", git.token);
      await session.writeSecret("gateway-token", gatewayToken);

      const task = {
        runId: run.id,
        mode: run.mode,
        model: allocation.modelId,
        maxTurns: this.config.maxTurns,
        gatewayUrl: `${apiUrl}/gateway/anthropic`,
        branch: run.branch,
        repo: { remoteUrl: git.remoteUrl, defaultBranch: link!.defaultBranch },
        author: { name: "AIEM Agent", email: "agent@aiem.invalid" },
        testCommand: "",
        ticket: {
          key: ticket.key,
          title: ticket.title,
          description: ticket.description,
          businessContext: ticket.businessContext,
          technicalContext: ticket.technicalContext,
          acceptanceCriteria: ticket.acceptanceCriteria,
          testingRequirements: ticket.testingRequirements,
          deliverables: ticket.deliverables,
        },
      };
      await session.writeFiles({ ".aiem/task.json": JSON.stringify(task) });

      const prepared = await this.step(session, ["prepare"], this.config.timeouts.prepareMs, note);
      if (prepared.status !== "prepared")
        throw new RunFailure(`cloning failed: ${prepared.message ?? "unknown"}`);

      // The platform decides how the project is tested, and runs it itself afterwards.
      const pkg = (await session.readFiles("repo/package.json")).get("repo/package.json");
      const lockfiles = await Promise.all(
        ["pnpm-lock.yaml", "package-lock.json"].map(async (f) =>
          (await session!.readFiles(`repo/${f}`)).size ? f : null,
        ),
      );
      const testCommand = detectTestCommand(
        pkg?.toString("utf8"),
        lockfiles.filter(Boolean) as string[],
      );
      if (!testCommand)
        throw new RunFailure("the repository has no test command (package.json scripts.test)");
      await session.writeFiles({ ".aiem/task.json": JSON.stringify({ ...task, testCommand }) });
      await this.update(run.id, { status: "implementing", testCommand });

      const implemented = await this.step(
        session,
        ["implement"],
        this.config.timeouts.agentMs,
        note,
      );
      await this.update(run.id, {
        agentSummary: String(implemented.summary ?? "").slice(0, 8000),
        changedFiles: (implemented.changedFiles as string[] | undefined) ?? [],
      });
      if (implemented.status === "no_changes") throw new RunFailure("the agent made no changes");
      if (implemented.status !== "implemented") {
        throw new RunFailure(
          `the agent did not finish: ${implemented.message ?? implemented.status}`,
        );
      }

      await this.update(run.id, { status: "verifying" });
      const tests = await session.exec(["sh", "-c", testCommand], {
        cwd: "repo",
        timeoutMs: this.config.timeouts.testMs,
        outputBytes: 256 * 1024,
      });
      note(`$ ${testCommand}\n${tail(tests.stdout + tests.stderr, 8000)}`);
      await this.update(run.id, {
        testExitCode: tests.exitCode,
        testOutput: tail(tests.stdout + tests.stderr, 20_000),
      });
      if (tests.timedOut) throw new RunFailure("the tests timed out", "timed_out");
      if (tests.exitCode !== 0) throw new RunFailure(`the tests failed (exit ${tests.exitCode})`);

      await this.update(run.id, { status: "pushing" });
      const pushed = await this.step(session, ["push"], this.config.timeouts.pushMs, note);
      if (pushed.status !== "pushed")
        throw new RunFailure(`push failed: ${pushed.message ?? "unknown"}`);

      const costUsd = await this.costOf(run.id);
      const pr = await this.github.openPullRequest(
        run.orgId,
        run.projectId,
        {
          title: `${ticket.key}: ${ticket.title}`,
          head: run.branch,
          body: prBody({
            ticket,
            summary: String(implemented.summary ?? ""),
            testCommand,
            tests,
            model: allocation.ref,
            mode: run.mode,
            costUsd,
            runId: run.id,
          }),
        },
        { type: "agent_run", id: run.id },
      );
      await this.finish(run, "pr_opened", "review_pending", {
        headSha: String(pushed.head ?? ""),
        prNumber: pr.number,
        prUrl: pr.url,
        log,
      });
      // Submit for independent review (spec 10.1), by another agent one tier higher.
      await session.close().catch(() => undefined);
      session = undefined;
      try {
        await this.review.request(run.orgId, run.id, null);
        await this.review.last;
      } catch (err) {
        this.log.warn(`run ${run.id}: review not started: ${String(err)}`);
      }
      return "pr_opened";
    } catch (err) {
      const status = err instanceof RunFailure ? err.status : "failed";
      const message = err instanceof Error ? err.message : String(err);
      if (!(err instanceof RunFailure)) this.log.error(`run ${run.id}: ${message}`);
      note(`error: ${message}`);
      await this.finish(run, status, "ready", { error: message.slice(0, 2000), log });
      return status;
    } finally {
      await session?.close().catch(() => undefined);
    }
  }

  /** Runs one agent-runner step and returns its AIEM_RESULT line. */
  private async step(
    session: SandboxSession,
    args: string[],
    timeoutMs: number,
    note: (t: string) => void,
  ): Promise<Record<string, unknown>> {
    const r: ExecResult = await session.exec(["node", "/opt/aiem/agent-runner.mjs", ...args], {
      timeoutMs,
      outputBytes: 512 * 1024,
    });
    note(tail(`$ agent-runner ${args.join(" ")}\n${r.stdout}${r.stderr}`, 30_000));
    if (r.timedOut)
      throw new RunFailure(
        `${args[0]} timed out after ${Math.round(timeoutMs / 60000)} min`,
        "timed_out",
      );
    return resultLine(r.stdout) ?? { status: "error", message: tail(r.stderr || r.stdout, 500) };
  }

  /** Model for this run: the allocation recorded when the run was queued. */
  private async allocation(run: TicketRunRow) {
    const refs = run.model.split(",");
    const model = await this.models.getModel(refs[0]!);
    if (!model) throw new RunFailure(`model ${refs[0]} is not in the registry`);
    return {
      ref: modelRef(model),
      modelId: model.modelId,
      models: refs,
      effort: (["low", "medium", "high", "max"].includes(run.effort ?? "")
        ? run.effort
        : undefined) as "low" | "medium" | "high" | "max" | undefined,
    };
  }

  private async costOf(runId: string): Promise<number> {
    const [row] = await this.db
      .select({ usd: sql<number>`coalesce(sum(${modelInvocations.costUsd}), 0)::float8` })
      .from(modelInvocations)
      .where(eq(modelInvocations.runId, runId));
    return Number(row?.usd ?? 0);
  }

  private async finish(
    run: TicketRunRow,
    status: TicketRunRow["status"],
    ticketStatus: "review_pending" | "ready",
    values: Partial<typeof ticketRuns.$inferInsert>,
  ) {
    await this.db.transaction(async (tx) => {
      await tx
        .update(ticketRuns)
        .set({ ...values, status, completedAt: sql`now()` })
        .where(eq(ticketRuns.id, run.id));
      await tx
        .update(tickets)
        .set({ status: ticketStatus })
        .where(and(eq(tickets.id, run.ticketId), eq(tickets.status, "in_progress")));
      await this.audit.append(tx, {
        orgId: run.orgId,
        actor: { type: "agent_run", id: run.id },
        action: status === "pr_opened" ? "ticket_run.pr_opened" : "ticket_run.failed",
        subject: { type: "ticket", id: run.ticketId },
        payload: {
          status,
          branch: run.branch,
          mode: run.mode,
          ...(values.prUrl ? { prUrl: values.prUrl } : {}),
          ...(values.error ? { error: values.error } : {}),
        },
      });
    });
  }
}
