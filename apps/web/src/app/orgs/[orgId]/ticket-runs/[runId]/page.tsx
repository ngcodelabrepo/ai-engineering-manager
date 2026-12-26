import { headers } from "next/headers";
import Link from "next/link";
import {
  api,
  handlePageError,
  type Me,
  type MergeReadiness,
  type BuildArtifact,
  type CiArtifacts,
  type MergeRequest,
  type Review,
  type TicketRun,
} from "../../../../../lib/api";
import { appBaseUrl, qrDataUrl } from "../../../../../lib/qr";
import { MergeDecision } from "../../../../merge-buttons";
import { CommentActions, RequestReviewButton } from "./review";
import { LiveRunLog } from "../../../../live-log";
import { RiskSummary } from "../../../../risk";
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
  let run: TicketRun, me: Me, reviews: Review[], merge: MergeReadiness | null;
  let requests: MergeRequest[];
  let builds: BuildArtifact[];
  const qrCodes: Record<string, string> = {};
  let ciArtifacts: CiArtifacts | null;
  try {
    [run, me, { reviews }] = await Promise.all([
      api<TicketRun>(`/orgs/${orgId}/ticket-runs/${runId}`),
      api<Me>("/me"),
      api<{ reviews: Review[] }>(`/orgs/${orgId}/ticket-runs/${runId}/reviews`),
    ]);
    requests = await api<MergeRequest[]>(`/orgs/${orgId}/ticket-runs/${runId}/merge-requests`);
    builds = await api<BuildArtifact[]>(`/orgs/${orgId}/ticket-runs/${runId}/builds`);
    // MD-5: a QR code per downloadable APK, to open its download on a phone.
    const base = appBaseUrl((await headers()).get("host"));
    for (const b of builds) {
      if (b.deletedAt === null && new Date(b.expiresAt) > new Date()) {
        qrCodes[b.id] = await qrDataUrl(`${base}/orgs/${orgId}/builds/${b.id}/download`);
      }
    }
    ciArtifacts = await api<CiArtifacts>(`/orgs/${orgId}/ticket-runs/${runId}/ci-artifacts`).catch(
      () => null,
    );
    merge =
      run.status === "pr_opened"
        ? await api<MergeReadiness>(`/orgs/${orgId}/ticket-runs/${runId}/merge-readiness`)
        : null;
  } catch (err) {
    handlePageError(err, `/orgs/${orgId}/ticket-runs/${runId}`);
  }
  const active = (STEPS as readonly string[]).indexOf(run.status);
  const role = me.organizations.find((o) => o.id === orgId)?.role ?? "";
  const canWrite = ["owner", "admin"].includes(role);
  const canWaive = ["owner", "approver"].includes(role);
  const reviewing = reviews.some((r) => r.status === "running");
  const fixing = run.fixCycles.some((c) => c.status === "running");
  const finished =
    ["pr_opened", "failed", "timed_out"].includes(run.status) && !reviewing && !fixing;

  return (
    <>
      <p>
        <Link href={`/orgs/${orgId}/plans/${run.ticket.planId}`}>← Back to plan</Link> ·{" "}
        <Link href={`/orgs/${orgId}/tickets/${run.ticketId}`}>Ticket trace</Link>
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
          {run.implementerRole && (
            <>
              {" "}
              · implementer{" "}
              <span data-testid="implementer">
                {run.implementerRole.replaceAll("_", " ")}
                {run.implementerRoleVersion !== null && ` v${run.implementerRoleVersion}`}
              </span>
            </>
          )}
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

      {run.escalation && (
        <section className="card" aria-label="Escalation">
          <h2>Needs a person</h2>
          <pre className="adr" data-testid="escalation">
            {run.escalation}
          </pre>
        </section>
      )}

      {run.fixCycles.length > 0 && (
        <section className="card" aria-label="Fix cycles">
          <h2>Fix cycles</h2>
          <ol>
            {run.fixCycles.map((c) => (
              <li key={c.id}>
                Fixing{" "}
                {c.trigger === "ci"
                  ? "CI failures"
                  : `${c.addressing.comments.length} review finding(s)`}
                : <span className="tag">{c.status}</span>{" "}
                {c.status === "pushed" && c.headShaAfter && (
                  <code>{c.headShaAfter.slice(0, 7)}</code>
                )}
                {c.error && <span className="error"> {c.error}</span>}
                {c.agentSummary && <p className="empty">{c.agentSummary}</p>}
              </li>
            ))}
          </ol>
        </section>
      )}

      {merge?.risk && (
        <section className="card">
          <h2>Change risk</h2>
          <RiskSummary risk={merge.risk} />
        </section>
      )}

      {merge && (
        <section className="card" aria-label="Merge readiness">
          <h2>Quality gates</h2>
          <p>
            <span className="tag" data-testid="merge-state">
              {merge.ready ? "ready to merge" : merge.state === "pending" ? "waiting" : "blocked"}
            </span>
            {merge.humanApprovalRequired && <span className="tag">a person must also approve</span>}
          </p>
          {merge.blockers.length > 0 && (
            <ul>
              {merge.blockers.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
          )}
          <table aria-label="Gates">
            <tbody>
              {merge.gates.map((g) => (
                <tr key={g.key}>
                  <th scope="row">
                    {g.detailsUrl ? <a href={g.detailsUrl}>{g.label}</a> : g.label}
                    {!g.critical && <span className="tag">advisory</span>}
                  </th>
                  <td>
                    <span className="tag">{g.status}</span>
                  </td>
                  <td className="empty">{g.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {requests.length > 0 && (
        <section className="card" aria-label="Merge">
          <h2>Merge</h2>
          {requests.map((r, i) => (
            <div key={r.id} className={i > 0 ? "empty" : undefined}>
              <p>
                <span className="tag" data-testid={i === 0 ? "merge-request" : undefined}>
                  {r.status}
                </span>{" "}
                commit <code>{r.headSha.slice(0, 7)}</code>
                {r.mergeCommitSha && (
                  <>
                    {" "}
                    → merged as <code>{r.mergeCommitSha.slice(0, 7)}</code>
                  </>
                )}
                {r.note && <span className="empty"> · “{r.note}”</span>}
              </p>
              {r.error && <p className="error">{r.error}</p>}
              {r.auto && (
                <p>
                  <span className="tag">auto</span> Approved by autonomous mode.
                </p>
              )}
              {r.autoSkipped && (
                <p className="empty">Autonomous mode left this to a person: {r.autoSkipped}.</p>
              )}
              {i === 0 && canWaive && (r.status === "pending" || r.status === "refused") && (
                <MergeDecision
                  orgId={orgId}
                  requestId={r.id}
                  status={r.status}
                  returnTo={`/orgs/${orgId}/ticket-runs/${runId}`}
                />
              )}
            </div>
          ))}
        </section>
      )}

      {(reviews.length > 0 || run.status === "pr_opened") && (
        <section className="card" aria-label="Reviews">
          <h2>Independent review</h2>
          {reviews.length === 0 && <p className="empty">Not reviewed yet.</p>}
          {reviews.map((r, i) => (
            <div key={r.id} className={i > 0 ? "empty" : undefined}>
              <h3>
                Round {r.round}:{" "}
                <span data-testid={i === 0 ? "review-outcome" : undefined}>
                  {r.status === "completed" ? r.outcome?.replaceAll("_", " ") : r.status}
                </span>
              </h3>
              <p className="empty">
                Reviewer {r.reviewerModel ?? "…"} (tier {r.reviewerTier ?? "?"}) · implementation
                tier {r.implementerTier}
              </p>
              {r.summary && <p>{r.summary}</p>}
              {r.error && <p className="error">{r.error}</p>}
              <ul className="list">
                {r.comments.map((c) => {
                  const blocking = c.severity === "blocker" || c.severity === "major";
                  return (
                    <li key={c.id}>
                      <div>
                        <span className="tag">{c.severity}</span>{" "}
                        <span className="tag">{c.category.replaceAll("_", " ")}</span>{" "}
                        {c.path && (
                          <code>
                            {c.path}
                            {c.line ? `:${c.line}` : ""}
                          </code>
                        )}
                        <p>{c.body}</p>
                        {c.suggestion && <pre className="adr">{c.suggestion}</pre>}
                        {c.resolvedAt ? (
                          <p className="empty">
                            {c.resolution}
                            {c.resolutionNote ? `: ${c.resolutionNote}` : ""}
                          </p>
                        ) : (
                          i === 0 &&
                          (blocking ? canWaive : canWrite) && (
                            <CommentActions
                              orgId={orgId}
                              runId={runId}
                              commentId={c.id}
                              blocking={blocking}
                            />
                          )
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {run.status === "pr_opened" && canWrite && !reviewing && (
            <RequestReviewButton orgId={orgId} runId={runId} />
          )}
        </section>
      )}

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
      {run.qaStatus && (
        <section className="card" aria-label="QA">
          <h2>
            QA tests{" "}
            <span className="tag" data-testid="qa-status">
              {run.qaStatus}
            </span>
          </h2>
          <p className="empty">
            Written by a separate QA agent
            {run.qaModel && (
              <>
                {" "}
                (<code>{run.qaModel}</code>)
              </>
            )}{" "}
            for the acceptance criteria; only test files are kept.
          </p>
          {run.qaFiles && run.qaFiles.length > 0 ? (
            <ul>
              {run.qaFiles.map((f) => (
                <li key={f}>
                  <code>{f}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">No new test files.</p>
          )}
          {run.qaSummary && (
            <details>
              <summary>QA summary</summary>
              <pre className="adr">{run.qaSummary}</pre>
            </details>
          )}
          {run.qaStatus === "failed" && run.qaOutput && <pre className="adr">{run.qaOutput}</pre>}
        </section>
      )}
      {run.buildStatus && (
        <section className="card" aria-label="Android build">
          <h2>
            Android build{" "}
            <span className="tag" data-testid="build-status">
              {run.buildStatus}
            </span>
          </h2>
          {run.buildStatus === "skipped" ? (
            <p className="empty">Skipped: {run.buildSummary ?? "nothing to build"}.</p>
          ) : (
            <p>
              Debug APK built by the platform after the tests
              {run.buildDurationMs !== null && <> in {Math.round(run.buildDurationMs / 1000)} s</>}
              {run.buildExitCode !== null && <> (exit {run.buildExitCode})</>}
              {run.buildSummary && <>: {run.buildSummary}</>}.
            </p>
          )}
          {builds.length > 0 && (
            <ul className="list" aria-label="Builds">
              {builds.map((b) => {
                const gone = b.deletedAt !== null || new Date(b.expiresAt) <= new Date();
                return (
                  <li key={b.id}>
                    <strong>{b.name}</strong> · {(b.sizeBytes / (1024 * 1024)).toFixed(1)} MB
                    {b.headSha && <> · {b.headSha.slice(0, 7)}</>} · SHA-256{" "}
                    <code title={b.sha256}>{b.sha256.slice(0, 16)}…</code> ·{" "}
                    {gone ? (
                      <span className="empty">expired</span>
                    ) : (
                      <>
                        <a href={`/orgs/${orgId}/builds/${b.id}/download`}>Download</a> (kept until{" "}
                        {new Date(b.expiresAt).toLocaleDateString()})
                      </>
                    )}
                    {qrCodes[b.id] && (
                      <figure className="qr">
                        <img
                          src={qrCodes[b.id]}
                          width={160}
                          height={160}
                          alt={`QR code to download ${b.name}`}
                          data-testid="build-qr"
                        />
                        <figcaption>
                          Scan on an Android phone: you sign in, then the APK downloads. The
                          download link itself lasts 15 minutes and is only for members of this
                          organisation.
                        </figcaption>
                      </figure>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {run.buildStatus === "failed" && run.buildOutput && (
            <pre className="adr">{run.buildOutput}</pre>
          )}
        </section>
      )}
      {ciArtifacts && (ciArtifacts.artifacts.length > 0 || !ciArtifacts.available) && (
        <section className="card" aria-label="CI artifacts">
          <h2>CI artifacts</h2>
          {!ciArtifacts.available ? (
            <p className="empty">{ciArtifacts.reason}</p>
          ) : (
            <ul className="list">
              {ciArtifacts.artifacts.map((a) => (
                <li key={`${a.runUrl}/${a.name}`}>
                  <strong>{a.name}</strong> · {(a.sizeBytes / (1024 * 1024)).toFixed(1)} MB ·{" "}
                  {a.digest && (
                    <>
                      SHA-256{" "}
                      <code title={a.digest}>{a.digest.replace(/^sha256:/, "").slice(0, 16)}…</code>{" "}
                      ·{" "}
                    </>
                  )}
                  {a.expiresAt && !a.expired && (
                    <>kept until {new Date(a.expiresAt).toLocaleDateString()} · </>
                  )}
                  {a.expired ? (
                    <span className="empty">expired</span>
                  ) : (
                    <>
                      <a href={a.runUrl}>Download on GitHub</a>
                      {a.workflowName && <> ({a.workflowName})</>}
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {run.analysisStatus && (
        <section className="card" aria-label="Static analysis">
          <h2>
            Static analysis{" "}
            <span className="tag" data-testid="analysis-status">
              {run.analysisStatus}
            </span>
          </h2>
          {run.analysisStatus === "skipped" ? (
            <p className="empty">Skipped: {run.analysisSummary ?? "no analyser"}.</p>
          ) : (
            <p>
              <code>{run.analysisCommand}</code>, run by the platform after the tests
              {run.analysisExitCode !== null && <> (exit {run.analysisExitCode})</>}.
            </p>
          )}
          {run.analysisStatus === "failed" && run.analysisOutput && (
            <pre className="adr">{run.analysisOutput}</pre>
          )}
        </section>
      )}
      {(run.log || !finished) && (
        <section className="card">
          {finished ? (
            <details>
              <summary>Run log</summary>
              <pre className="adr log">{run.log}</pre>
            </details>
          ) : (
            <>
              <h2>Live log</h2>
              <LiveRunLog orgId={orgId} runId={run.id} initialLog={run.log ?? ""} active />
            </>
          )}
        </section>
      )}
    </>
  );
}
