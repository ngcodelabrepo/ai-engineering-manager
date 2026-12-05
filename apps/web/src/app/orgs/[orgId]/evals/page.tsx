import Link from "next/link";
import {
  api,
  handlePageError,
  type EvalRun,
  type EvalScore,
  type EvalSuite,
  type Me,
} from "../../../../lib/api";
import { AcknowledgeButton, SetUpSuiteButton, StartEvalForm } from "../../../eval-buttons";
import { change, pct, usd } from "./format";

export const dynamic = "force-dynamic";

/** MA-14: manual evaluation runs, scores per role and model, regression alerts. */
export default async function EvalsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const path = `/orgs/${orgId}/evals`;
  let me: Me, suites: EvalSuite[], runs: EvalRun[], scores: EvalScore[], alerts: EvalScore[];
  try {
    [me, suites, runs, scores, alerts] = await Promise.all([
      api<Me>("/me"),
      api<EvalSuite[]>(`/orgs/${orgId}/eval-suites`),
      api<EvalRun[]>(`/orgs/${orgId}/evals`),
      api<EvalScore[]>(`/orgs/${orgId}/eval-scores`),
      api<EvalScore[]>(`/orgs/${orgId}/eval-alerts`),
    ]);
  } catch (err) {
    handlePageError(err, path);
  }
  const role = me.organizations.find((o) => o.id === orgId)?.role ?? "";
  const running = runs.some((r) => r.status === "running");

  return (
    <>
      <p>
        <Link href={`/orgs/${orgId}`}>← Back to organisation</Link>
      </p>
      <h1>Evaluations</h1>
      <p className="empty">
        Sample repositories × tickets with known acceptance criteria, run through the normal
        pipeline. Started by hand only. A score that drops by more than 10% against the previous one
        for the same role and model raises an alert.
      </p>

      {alerts.map((a) => (
        <section key={a.id} className="card" role="alert" aria-label="Regression">
          <h2 className="error">Regression: {a.suite}</h2>
          <p>
            {a.role} on <code>{a.model}</code> ({a.mode}): {pct(a.baselineScore)} → {pct(a.score)} (
            {change(a.changePct)}
            ). <Link href={`${path}/${a.evalRunId}`}>See the cases</Link>
          </p>
          {role === "owner" && <AcknowledgeButton orgId={orgId} scoreId={a.id} returnTo={path} />}
        </section>
      ))}

      {suites.map((s) => (
        <section key={s.id} className="card" aria-label={`Suite ${s.id}`}>
          <h2>{s.title}</h2>
          <p>
            {s.kind === "review" ? "Reviews known changes" : "Implements tickets"} · role{" "}
            <span className="tag">{s.role}</span> · {s.cases.length}{" "}
            {s.kind === "review" ? "changes" : "tickets"} · repository: {s.repository}
          </p>
          {!s.projectId ? (
            ["owner", "admin"].includes(role) ? (
              <SetUpSuiteButton orgId={orgId} suite={s.id} returnTo={path} />
            ) : (
              <p className="empty">Not set up yet.</p>
            )
          ) : !s.repositoryLinked ? (
            <p>
              <Link href={`/orgs/${orgId}/projects/${s.projectId}/repository`}>
                Link the sample repository
              </Link>{" "}
              to the suite&apos;s project.
            </p>
          ) : (
            <>
              <p>
                Runs against <code>{s.repositoryLinked}</code> in{" "}
                <Link href={`/orgs/${orgId}/projects/${s.projectId}`}>its own project</Link>.
              </p>
              {role === "owner" && !running && (
                <StartEvalForm
                  orgId={orgId}
                  suite={s.id}
                  returnTo={path}
                  live={s.estimate.live}
                  maxUsd={s.estimate.maxUsd}
                  cases={s.estimate.cases}
                />
              )}
            </>
          )}
        </section>
      ))}

      <section className="card" aria-label="Scores">
        <h2>Scores by role and model</h2>
        {scores.length === 0 ? (
          <p className="empty">No scores yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Suite</th>
                <th>Role</th>
                <th>Model</th>
                <th>Score</th>
                <th>Recall / false blocks</th>
                <th>Change</th>
                <th>Passed</th>
                <th>Cost</th>
              </tr>
            </thead>
            <tbody>
              {scores.map((s) => (
                <tr key={s.id}>
                  <td>
                    <Link href={`${path}/${s.evalRunId}`}>
                      {new Date(s.createdAt).toLocaleString()}
                    </Link>
                  </td>
                  <td>{s.suite}</td>
                  <td>{s.role}</td>
                  <td>
                    <code>{s.model}</code>{" "}
                    {s.mode === "scripted" && <span className="tag">scripted</span>}
                  </td>
                  <td>{pct(s.score)}</td>
                  <td>
                    {s.recall === null ? "–" : `${pct(s.recall)} / ${pct(s.falsePositiveRate)}`}
                  </td>
                  <td className={s.regression ? "error" : undefined}>
                    {change(s.changePct)} {s.regression && <span className="tag">regression</span>}
                  </td>
                  <td>
                    {s.passed}/{s.cases}
                  </td>
                  <td>{usd(s.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card" aria-label="Runs">
        <h2>Runs</h2>
        {runs.length === 0 ? (
          <p className="empty">No evaluations yet.</p>
        ) : (
          <ul className="list">
            {runs.map((r) => (
              <li key={r.id}>
                <Link href={`${path}/${r.id}`}>
                  {r.suite} · {new Date(r.createdAt).toLocaleString()}
                </Link>
                <span>
                  {pct(r.score)} · {usd(r.costUsd)} <span className="tag">{r.status}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
