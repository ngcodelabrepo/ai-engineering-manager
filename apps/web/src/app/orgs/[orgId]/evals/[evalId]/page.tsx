import Link from "next/link";
import {
  api,
  handlePageError,
  type EvalCase,
  type EvalRun,
  type EvalScore,
} from "../../../../../lib/api";
import { change, pct, usd } from "../format";

export const dynamic = "force-dynamic";

export default async function EvalRunPage({
  params,
}: {
  params: Promise<{ orgId: string; evalId: string }>;
}) {
  const { orgId, evalId } = await params;
  const path = `/orgs/${orgId}/evals/${evalId}`;
  let run: EvalRun & { cases: EvalCase[]; scores: EvalScore[] };
  try {
    run = await api(`/orgs/${orgId}/evals/${evalId}`);
  } catch (err) {
    handlePageError(err, path);
  }
  const review = run.cases.some((c) => c.expectDefect !== null);
  // MD-6: suites that score builds record each case's APK build.
  const builds = run.cases.some((c) => c.buildStatus !== null);
  return (
    <>
      <p>
        <Link href={`/orgs/${orgId}/evals`}>← Evaluations</Link>
      </p>
      <h1>
        {run.suite} <span className="tag">{run.status}</span>
      </h1>
      <p>
        Overall {pct(run.score)} · {usd(run.costUsd)} · {run.mode} · started{" "}
        {new Date(run.createdAt).toLocaleString()}
      </p>
      {run.error && <p className="error">{run.error}</p>}
      {run.scores.map((s) => (
        <p key={s.id} className={s.regression ? "error" : undefined}>
          {s.role} on <code>{s.model}</code>: {pct(s.score)} ({s.passed}/{s.cases} passed,{" "}
          {change(s.changePct)})
          {s.recall !== null && (
            <>
              {" "}
              · recall {pct(s.recall)} · false blocks {pct(s.falsePositiveRate)}
            </>
          )}
          {s.regression && <span className="tag">regression</span>}
        </p>
      ))}
      <section className="card" aria-label="Cases">
        <h2>Cases</h2>
        <table>
          <thead>
            <tr>
              <th>Ticket</th>
              <th>Result</th>
              <th>Score</th>
              <th>{review ? "Change" : "Fix cycles"}</th>
              {builds && <th>APK build</th>}
              <th>Cost</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {run.cases.map((c) => (
              <tr key={c.id}>
                <td>
                  {c.caseKey}: {c.title}
                </td>
                <td>
                  <span className="tag">{c.status}</span>
                </td>
                <td>{pct(c.score)}</td>
                <td>
                  {review
                    ? `${c.expectDefect ? "planted defect" : "clean"}${c.flagged === null ? "" : c.flagged ? ", blocked" : ", let through"}`
                    : c.fixCycles}
                </td>
                {builds && (
                  <td>
                    <span className="tag" data-testid="case-build">
                      {c.buildStatus ?? "not built"}
                    </span>
                  </td>
                )}
                <td>{usd(c.costUsd)}</td>
                <td>
                  {c.detail}{" "}
                  {c.ticketRunId && (
                    <Link href={`/orgs/${orgId}/ticket-runs/${c.ticketRunId}`}>run</Link>
                  )}{" "}
                  {c.prUrl && <a href={c.prUrl}>PR</a>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
