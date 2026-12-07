import Link from "next/link";
import {
  api,
  ApiError,
  handlePageError,
  type AgentRun,
  type ArchitectureVersionSummary,
  type Me,
  type PlanSummary,
  type Project,
  type RepositoryLink,
  type Requirement,
  type TechPreference,
} from "../../../../../lib/api";
import { AnalyseButton } from "./analysis";
import { AddRequirementForm, GenerateArchitectureButton, GeneratePlanButton } from "./architecture";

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
  let runs: AgentRun[], me: Me, versions: ArchitectureVersionSummary[], plans: PlanSummary[];
  let repo: RepositoryLink | null;
  try {
    [project, requirements, preferences, runs, me, versions, plans, repo] = await Promise.all([
      api<Project>(base),
      api<Requirement[]>(`${base}/requirements`),
      api<TechPreference[]>(`${base}/tech-preferences`),
      api<AgentRun[]>(`${base}/agent-runs`),
      api<Me>("/me"),
      api<ArchitectureVersionSummary[]>(`${base}/architecture`),
      api<PlanSummary[]>(`${base}/plans`),
      api<RepositoryLink>(`${base}/repository`).catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      }),
    ]);
  } catch (err) {
    handlePageError(err, base);
  }

  const canWrite = ["owner", "admin"].includes(
    me.organizations.find((o) => o.id === orgId)?.role ?? "",
  );
  const latest = runs.find((r) => r.role === "product_manager");
  const analysis = latest?.status === "succeeded" ? latest.output : null;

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
        {canWrite && <AddRequirementForm orgId={orgId} projectId={projectId} />}
      </section>
      <section className="card" aria-label="Requirements analysis">
        <h2>Requirements analysis</h2>
        {latest && (
          <p className="empty">
            Last run: {latest.status}
            {latest.model ? ` · ${latest.model}` : ""} · US${latest.costUsd.toFixed(4)}
            {latest.status === "failed" && latest.error ? ` · ${latest.error}` : ""}
          </p>
        )}
        {analysis ? (
          <>
            <p>{analysis.summary}</p>
            <h3>User stories</h3>
            <ul className="list" aria-label="User stories">
              {analysis.userStories.map((s) => (
                <li key={s.id} style={{ display: "block" }}>
                  <strong>
                    {s.id} · {s.priority}
                  </strong>
                  <p>
                    As {s.asA}, I want {s.iWant}, so that {s.soThat}.
                  </p>
                  <ul>
                    {s.acceptanceCriteria.map((c, i) => (
                      <li key={i}>{c}</li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
            {(
              [
                ["Missing requirements", analysis.missingRequirements],
                ["Open questions", analysis.openQuestions],
                ["Risks", analysis.risks],
              ] as const
            ).map(([title, items]) =>
              items.length ? (
                <div key={title}>
                  <h3>{title}</h3>
                  <ul>
                    {items.map((x, i) => (
                      <li key={i}>{x}</li>
                    ))}
                  </ul>
                </div>
              ) : null,
            )}
          </>
        ) : (
          !latest && <p className="empty">No analysis yet.</p>
        )}
        {canWrite && requirements.length > 0 && (
          <AnalyseButton orgId={orgId} projectId={projectId} />
        )}
      </section>
      <section className="card" aria-label="Architecture">
        <h2>Architecture</h2>
        {versions.length === 0 ? (
          <p className="empty">No architecture yet.</p>
        ) : (
          <ul className="list" aria-label="Architecture versions">
            {versions.map((v) => (
              <li key={v.id}>
                <Link href={`/orgs/${orgId}/architecture/${v.id}`}>Version {v.number}</Link>
                <span className="tag">
                  {v.status === "approved" ? "approved · locked" : v.status}
                </span>
              </li>
            ))}
          </ul>
        )}
        {canWrite && requirements.length > 0 && (
          <GenerateArchitectureButton orgId={orgId} projectId={projectId} />
        )}
      </section>
      <section className="card" aria-label="Plan">
        <h2>Plan</h2>
        {!versions.some((v) => v.status === "approved") ? (
          <p className="empty">Tickets are generated from an approved, locked architecture.</p>
        ) : plans.length === 0 ? (
          <p className="empty">No plan yet.</p>
        ) : (
          <ul className="list" aria-label="Plans">
            {plans.map((p) => (
              <li key={p.id}>
                <Link href={`/orgs/${orgId}/plans/${p.id}`}>Plan {p.number}</Link>
                <span className="tag">{p.status === "ready" ? "current" : p.status}</span>
              </li>
            ))}
          </ul>
        )}
        {canWrite && versions.some((v) => v.status === "approved") && (
          <GeneratePlanButton orgId={orgId} projectId={projectId} />
        )}
      </section>
      <section className="card" aria-label="Repository">
        <h2>Repository</h2>
        {repo ? (
          <p>
            <strong>{repo.fullName}</strong> <span className="tag">{repo.defaultBranch}</span>{" "}
            <span className="tag" aria-label="Language">
              {repo.profile.label}
              {repo.languageSource === "manual" ? " (set by an admin)" : ""}
            </span>
          </p>
        ) : (
          <p className="empty">No repository linked.</p>
        )}
        {canWrite && (
          <Link href={`${base}/repository`}>
            {repo ? "Change repository" : "Link a repository"}
          </Link>
        )}
        <p>
          <Link href={`${base}/risk`}>Change risk rules</Link> ·{" "}
          <Link href={`${base}/autonomy`}>Autonomous mode</Link>
        </p>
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
