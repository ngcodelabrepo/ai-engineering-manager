import Link from "next/link";
import {
  api,
  handlePageError,
  type Project,
  type Requirement,
  type TechPreference,
} from "../../../../../lib/api";

export const dynamic = "force-dynamic";

/**
 * Project workspace skeleton: overview, requirements and technology preferences.
 * Architecture, tickets, agents and pull requests get their own tabs in later milestones.
 */
export default async function ProjectPage({
  params,
}: {
  params: Promise<{ orgId: string; projectId: string }>;
}) {
  const { orgId, projectId } = await params;
  const base = `/orgs/${orgId}/projects/${projectId}`;
  let project: Project, requirements: Requirement[], preferences: TechPreference[];
  try {
    [project, requirements, preferences] = await Promise.all([
      api<Project>(base),
      api<Requirement[]>(`${base}/requirements`),
      api<TechPreference[]>(`${base}/tech-preferences`),
    ]);
  } catch (err) {
    handlePageError(err, base);
  }

  return (
    <>
      <p>
        <Link href={`/orgs/${orgId}`}>← Back to organisation</Link>
      </p>
      <h1>{project.name}</h1>
      <section className="card">
        <h2>Overview</h2>
        <p>{project.description || <span className="empty">No description.</span>}</p>
        <p>
          <span className="tag">{project.status}</span>{" "}
          <span className="tag">autonomy: {project.autonomyMode}</span>
        </p>
      </section>
      <section className="card">
        <h2>Requirements</h2>
        {requirements.length === 0 ? (
          <p className="empty">No requirements yet.</p>
        ) : (
          <ul className="list">
            {requirements.map((r) => (
              <li key={r.requirementId}>
                <span>{r.body}</span>
                <span className="tag">
                  {r.kind} · v{r.version}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="card">
        <h2>Technology preferences</h2>
        {preferences.length === 0 ? (
          <p className="empty">None set. The architecture team will recommend options.</p>
        ) : (
          <ul className="list">
            {preferences.map((t) => (
              <li key={t.layer}>
                <span>
                  {t.layer}: {t.preference}
                </span>
                {t.isHardConstraint && <span className="tag">hard constraint</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
