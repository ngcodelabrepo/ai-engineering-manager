import Link from "next/link";
import { api, handlePageError, type TicketTrace, type TraceRun } from "../../../../../lib/api";
import { LiveRunLog } from "../../../../live-log";
import { RiskSummary } from "../../../../risk";

export const dynamic = "force-dynamic";

const usd = (n: number) => `US$${n.toFixed(n > 0 && n < 0.01 ? 4 : 2)}`;
const short = (sha: string | null) => (sha ? sha.slice(0, 7) : "–");
const firstLine = (m: string) => m.split("\n")[0];
const when = (s: string) => new Date(s).toLocaleString();

/** MA-15: everything that happened to one ticket, in one place. */
export default async function TicketTracePage({
  params,
}: {
  params: Promise<{ orgId: string; ticketId: string }>;
}) {
  const { orgId, ticketId } = await params;
  const path = `/orgs/${orgId}/tickets/${ticketId}`;
  let trace: TicketTrace;
  try {
    trace = await api<TicketTrace>(`/orgs/${orgId}/tickets/${ticketId}/trace`);
  } catch (err) {
    handlePageError(err, path);
  }
  const { ticket, costs, runs, timeline } = trace;

  return (
    <>
      <p>
        <Link href={`/orgs/${orgId}/plans/${ticket.planId}`}>← Back to plan</Link>
      </p>
      <h1>
        {ticket.key}: {ticket.title}
      </h1>
      <p>
        <span className="tag" data-testid="ticket-status">
          {ticket.status.replace("_", " ")}
        </span>{" "}
        <span className="empty">
          {ticket.assignedRole} · {ticket.complexity} complexity · {ticket.priority} priority
          {trace.repository && (
            <>
              {" "}
              · <code>{trace.repository}</code>
            </>
          )}
        </span>
      </p>
      <details>
        <summary>Ticket</summary>
        <p>{ticket.description}</p>
        <ul>
          {ticket.acceptanceCriteria.map((c, i) => (
            <li key={i}>{c}</li>
          ))}
        </ul>
      </details>

      <section className="card" aria-label="Costs">
        <h2>Costs</h2>
        <p>
          <strong data-testid="cost-total">{usd(costs.totalUsd)}</strong> in {costs.calls} model
          calls ({costs.inputTokens.toLocaleString()} input / {costs.outputTokens.toLocaleString()}{" "}
          output tokens): implementation {usd(costs.implementationUsd)}, QA {usd(costs.qaUsd)},
          review {usd(costs.reviewUsd)}
          {costs.otherUsd > 0 && <>, other {usd(costs.otherUsd)}</>}.
        </p>
        {costs.byModel.length > 0 && (
          <ul className="list">
            {costs.byModel.map((m) => (
              <li key={m.model}>
                <code>{m.model}</code>
                <span>
                  {usd(m.usd)} · {m.calls} calls
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {runs.length === 0 && <p className="empty">No agent has worked on this ticket yet.</p>}
      {runs.map((run) => (
        <RunSection key={run.id} orgId={orgId} run={run} />
      ))}

      <section className="card" aria-label="Timeline">
        <h2>Timeline</h2>
        {timeline.length === 0 ? (
          <p className="empty">Nothing recorded yet.</p>
        ) : (
          <ol className="timeline">
            {timeline.map((e, i) => (
              <li key={i}>
                <span className="empty">{when(e.at)}</span> {e.action.replace(/[._]/g, " ")} by{" "}
                {e.actor}
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

function RunSection({ orgId, run }: { orgId: string; run: TraceRun }) {
  return (
    <section className="card" aria-label={`Run ${run.attempt}`}>
      <h2>
        Run {run.attempt}{" "}
        <span className="tag" data-testid={`run-${run.attempt}-status`}>
          {run.status.replace("_", " ")}
        </span>
      </h2>
      <p className="empty">
        {run.mode === "scripted" ? "scripted (model calls off)" : <code>{run.model}</code>}
        {run.effort && <> · effort {run.effort}</>} · started {when(run.createdAt)} · implementation{" "}
        {usd(run.cost.implementationUsd)} · QA {usd(run.cost.qaUsd)} · review{" "}
        {usd(run.cost.reviewUsd)} ·{" "}
        <Link href={`/orgs/${orgId}/ticket-runs/${run.id}`}>gates and details</Link>
      </p>
      <p>
        Branch <code data-testid="branch">{run.branch}</code>
        {run.prUrl && (
          <>
            {" "}
            · <a href={run.prUrl}>pull request #{run.prNumber}</a>
          </>
        )}
        {run.testCommand && (
          <>
            {" "}
            · <code>{run.testCommand}</code>{" "}
            {run.testExitCode === null
              ? ""
              : run.testExitCode === 0
                ? "passed"
                : `failed (exit ${run.testExitCode})`}
          </>
        )}
      </p>
      {run.risk && <RiskSummary risk={run.risk} compact />}
      {run.error && <p className="error">{run.error}</p>}
      {run.escalation && <pre className="adr">{run.escalation}</pre>}
      {run.qa.status && (
        <p>
          QA tests: <span className="tag">{run.qa.status}</span>{" "}
          <span className="empty">
            {run.qa.files.length} test file(s){run.qa.model && <> by {run.qa.model}</>}
          </span>
        </p>
      )}

      {run.prNumber && (
        <>
          <h3>Commits</h3>
          {run.commitsError && <p className="empty">{run.commitsError}</p>}
          {run.commits && (
            <ol aria-label="Commits">
              {run.commits.map((c) => (
                <li key={c.sha}>
                  <code>{short(c.sha)}</code> {firstLine(c.message)}{" "}
                  <span className="empty">· {c.author}</span>
                </li>
              ))}
            </ol>
          )}
        </>
      )}

      {run.fixCycles.length > 0 && (
        <>
          <h3>Fix cycles</h3>
          <ul>
            {run.fixCycles.map((c) => (
              <li key={c.cycle}>
                Cycle {c.cycle} ({c.trigger}): {c.status}
                {c.headShaAfter && (
                  <>
                    {" "}
                    → <code>{short(c.headShaAfter)}</code>
                  </>
                )}
                {c.error && <span className="error"> {c.error}</span>}
              </li>
            ))}
          </ul>
        </>
      )}

      {run.reviews.length > 0 && (
        <>
          <h3>Review history</h3>
          {run.reviews.map((r) => (
            <div key={r.id} aria-label={`Review round ${r.round}`}>
              <p>
                Round {r.round} on <code>{short(r.headSha)}</code>:{" "}
                <span className="tag">{(r.outcome ?? r.status).replaceAll("_", " ")}</span>{" "}
                <span className="empty">
                  {r.reviewerModel ?? "a person"}
                  {r.reviewerTier !== null && <> (Tier {r.reviewerTier})</>} · {usd(r.costUsd)}
                </span>
              </p>
              {r.summary && <p>{r.summary}</p>}
              {r.error && <p className="error">{r.error}</p>}
              {r.comments.length > 0 && (
                <ul>
                  {r.comments.map((c) => (
                    <li key={c.id}>
                      <span className="tag">{c.severity}</span> {c.category}
                      {c.path && (
                        <>
                          {" "}
                          <code>
                            {c.path}
                            {c.line ? `:${c.line}` : ""}
                          </code>
                        </>
                      )}
                      : {c.body}
                      {c.resolution && <span className="empty"> ({c.resolution})</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </>
      )}

      {run.mergeRequests.length > 0 && (
        <>
          <h3>Merge</h3>
          <ul>
            {run.mergeRequests.map((m) => (
              <li key={m.id}>
                <span className="tag">{m.status}</span> commit <code>{short(m.headSha)}</code>
                {m.mergeCommitSha && (
                  <>
                    {" "}
                    → merged as <code>{short(m.mergeCommitSha)}</code>
                  </>
                )}
                {m.error && <span className="error"> {m.error}</span>}
              </li>
            ))}
          </ul>
        </>
      )}

      {run.active && (
        <>
          <h3>Live log</h3>
          <LiveRunLog orgId={orgId} runId={run.id} initialLog="" active />
        </>
      )}
    </section>
  );
}
