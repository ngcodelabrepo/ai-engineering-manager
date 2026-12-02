import Link from "next/link";
import { api, handlePageError, type ArchitectureVersion, type Me } from "../../../../../lib/api";
import { RefreshWhileGenerating } from "../../../../refresh";
import { ApproveArchitectureButton, DecisionActions } from "./board";

export const dynamic = "force-dynamic";

const FIELDS = [
  ["Scalability", "scalability"],
  ["Performance", "performance"],
  ["Security", "security"],
  ["Operational complexity", "operationalComplexity"],
  ["Cost", "cost"],
  ["Compatibility", "compatibility"],
] as const;

/**
 * Decision Board (spec Parts 6.7 and 6.8): every decision with its options and justification,
 * per-decision approval, final approval that locks the version, and the resulting ADRs.
 * An AI recommendation is shown as "recommended", never as approved.
 */
export default async function ArchitecturePage({
  params,
}: {
  params: Promise<{ orgId: string; versionId: string }>;
}) {
  const { orgId, versionId } = await params;
  const path = `/orgs/${orgId}/architecture/${versionId}`;
  let v: ArchitectureVersion, me: Me;
  try {
    [v, me] = await Promise.all([
      api<ArchitectureVersion>(`/orgs/${orgId}/architecture-versions/${versionId}`),
      api<Me>("/me"),
    ]);
  } catch (err) {
    handlePageError(err, path);
  }
  const role = me.organizations.find((o) => o.id === orgId)?.role ?? "";
  const canDecide = ["owner", "approver"].includes(role) && v.status === "draft";
  const allApproved = v.decisions.length > 0 && v.decisions.every((d) => d.status === "approved");
  const locked = v.status === "approved" || v.status === "superseded";

  return (
    <>
      <p>
        <Link href={`/orgs/${orgId}/projects/${v.projectId}`}>← Back to project</Link>
      </p>
      <h1>Architecture version {v.number}</h1>
      <p>
        <span className="tag">{v.status === "approved" ? "approved · locked" : v.status}</span>
        {v.lockedAt && (
          <span className="empty"> Locked {new Date(v.lockedAt).toLocaleString("en-GB")}</span>
        )}
      </p>
      {v.status === "generating" && (
        <section className="card">
          <p>The architecture team is discussing. This page updates by itself.</p>
          <RefreshWhileGenerating />
        </section>
      )}
      {v.status === "failed" && (
        <section className="card">
          <p role="alert" className="error">
            The discussion failed: {v.error}
          </p>
        </section>
      )}
      {v.summary && (
        <section className="card">
          <h2>Summary</h2>
          <p>{v.summary}</p>
          {v.openRisks.length > 0 && (
            <>
              <h3>Open risks</h3>
              <ul>
                {v.openRisks.map((r, i) => (
                  <li key={i}>
                    <span className="tag">{r.severity}</span> {r.risk}{" "}
                    <span className="empty">({r.raisedBy})</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      {v.decisions.length > 0 && <h2>Decisions</h2>}
      {v.decisions.map((d) => (
        <section key={d.id} className="card" aria-label={`Decision: ${d.category}`}>
          <h3>{d.title}</h3>
          <p>
            <span className="tag">{d.category}</span>{" "}
            <span className="tag" data-testid="decision-status">
              {d.status === "approved" ? `approved: ${d.selected}` : d.status.replace("_", " ")}
            </span>{" "}
            {d.source === "user" ? (
              <span className="tag">hard constraint</span>
            ) : (
              <span className="tag">AI recommends: {d.recommended}</span>
            )}
          </p>
          <p>{d.context}</p>
          <p>
            <strong>Why:</strong> {d.rationale}
          </p>
          {d.dependsOn.length > 0 && <p className="empty">Depends on: {d.dependsOn.join(", ")}</p>}
          {d.note && <p className="empty">Note: {d.note}</p>}
          <div className="scroll">
            <table aria-label={`Options for ${d.category}`}>
              <thead>
                <tr>
                  <th scope="col">Option</th>
                  <th scope="col">Advantages</th>
                  <th scope="col">Disadvantages</th>
                  {FIELDS.map(([label]) => (
                    <th key={label} scope="col">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {d.options.map((o) => (
                  <tr key={o.id}>
                    <th scope="row">
                      {o.technology}
                      {o.technology === d.recommended && <div className="tag">recommended</div>}
                      <div className="empty">{o.summary}</div>
                    </th>
                    <td>
                      <ul>
                        {o.advantages.map((x, i) => (
                          <li key={i}>{x}</li>
                        ))}
                      </ul>
                    </td>
                    <td>
                      <ul>
                        {o.disadvantages.map((x, i) => (
                          <li key={i}>{x}</li>
                        ))}
                      </ul>
                    </td>
                    {FIELDS.map(([label, key]) => (
                      <td key={label}>{o[key]}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {canDecide && <DecisionActions orgId={orgId} versionId={versionId} decision={d} />}
        </section>
      ))}

      {canDecide && (
        <section className="card">
          <h2>Final approval</h2>
          <p>
            Approving locks this architecture. Tickets are generated only from a locked
            architecture.
          </p>
          <ApproveArchitectureButton orgId={orgId} versionId={versionId} ready={allApproved} />
        </section>
      )}

      {locked && v.adrs.length > 0 && (
        <section className="card" aria-label="Architecture decision records">
          <h2>Architecture decision records</h2>
          {v.adrs.map((a) => (
            <details key={a.id}>
              <summary>
                ADR-{a.number}: {a.title}
              </summary>
              <pre className="adr">{a.body}</pre>
            </details>
          ))}
        </section>
      )}

      {v.discussion.length > 0 && (
        <section className="card">
          <h2>Discussion</h2>
          {v.discussion.map((m) => (
            <details key={m.id}>
              <summary>
                Round {m.round} · {m.role.replaceAll("_", " ")} · {m.kind}
              </summary>
              <pre className="adr">{JSON.stringify(m.body, null, 2)}</pre>
            </details>
          ))}
        </section>
      )}
    </>
  );
}
