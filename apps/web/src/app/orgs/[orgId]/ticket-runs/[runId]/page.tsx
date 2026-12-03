import Link from "next/link";
import { api, handlePageError, type TicketRun } from "../../../../../lib/api";
import { RefreshWhileGenerating } from "../../../../refresh";

export const dynamic = "force-dynamic";

const STEPS = ["queued", "preparing", "implementing", "verifying", "pushing", "pr_opened"] as const;
const LABEL: Record<string, string> = {
  queued: "Queued",
  preparing: "Cloning in a sandbox",
  implementing: "Agent implementing",
  verifying: "Running the tests",
  pushing: "Pushing the ai/ branch",
  pr_opened: "Pull request opened",
  failed: "Failed",
  timed_out: "Timed out",
};

/** One agent run on a ticket: progress, verification, the pull request, cost and log. */
export default async function TicketRunPage({
  params,
}: {
  params: Promise<{ orgId: string; runId: string }>;
}) {
  const { orgId, runId } = await params;
  let run: TicketRun;
  try {
    run = await api<TicketRun>(`/orgs/${orgId}/ticket-runs/${runId}`);
  } catch (err) {
    handlePageError(err, `/orgs/${orgId}/ticket-runs/${runId}`);
  }
  const active = (STEPS as readonly string[]).indexOf(run.status);
  const finished = ["pr_opened", "failed", "timed_out"].includes(run.status);

  return (
    <>
      <p>
        <Link href={`/orgs/${orgId}/plans/${run.ticket.planId}`}>← Back to plan</Link>
      </p>
      <h1>
        {run.ticket.key}: {run.ticket.title}
      </h1>
      <p>
        <span className="tag" data-testid="run-status">
          {LABEL[run.status]}
        </span>{" "}
        <span className="empty">
          Attempt {run.attempt} ·{" "}
          {run.mode === "scripted" ? "scripted check (model calls off)" : run.model.split(",")[0]} ·
          US$
          {run.costUsd.toFixed(4)} in {run.modelCalls} model calls
        </span>
      </p>
      {!finished && <RefreshWhileGenerating />}

      <section className="card">
        <h2>Progress</h2>
        <ol>
          {STEPS.map((s, i) => (
            <li key={s}>
              {LABEL[s]}{" "}
              <span className="tag">
                {run.status === s ? "now" : active > i || run.status === "pr_opened" ? "done" : ""}
              </span>
            </li>
          ))}
        </ol>
        {run.error && (
          <p role="alert" className="error">
            {run.error}
          </p>
        )}
        <p className="empty">
          Branch <code>{run.branch}</code>
        </p>
        {run.prUrl && (
          <p>
            <a href={run.prUrl}>Pull request #{run.prNumber}</a>
          </p>
        )}
      </section>

      {run.agentSummary && (
        <section className="card">
          <h2>Agent summary</h2>
          <p>{run.agentSummary}</p>
          {run.changedFiles?.length ? (
            <p className="empty">Changed: {run.changedFiles.join(", ")}</p>
          ) : null}
        </section>
      )}
      {run.testCommand && (
        <section className="card">
          <h2>Verification</h2>
          <p>
            <code>{run.testCommand}</code>{" "}
            {run.testExitCode !== null && (
              <span className="tag">
                {run.testExitCode === 0 ? "passed" : `failed (exit ${run.testExitCode})`}
              </span>
            )}
          </p>
          {run.testOutput && <pre className="adr">{run.testOutput}</pre>}
        </section>
      )}
      {run.log && (
        <section className="card">
          <details>
            <summary>Run log</summary>
            <pre className="adr">{run.log}</pre>
          </details>
        </section>
      )}
    </>
  );
}
