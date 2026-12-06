import Link from "next/link";
import { PauseAllButton } from "../../autonomy-buttons";
import { notFound } from "next/navigation";
import {
  api,
  handlePageError,
  type EvalScore,
  type GitHubOverview,
  type Me,
  type Member,
  type Project,
} from "../../../lib/api";
import { ConnectGitHubButton } from "../../github-buttons";
import { CreateProjectForm } from "../../forms";

export const dynamic = "force-dynamic";

const CAN_WRITE = new Set(["owner", "admin"]);

export default async function OrgPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const path = `/orgs/${orgId}`;
  let me: Me, projects: Project[], members: Member[], github: GitHubOverview, alerts: EvalScore[];
  try {
    [me, projects, members, github, alerts] = await Promise.all([
      api<Me>("/me"),
      api<Project[]>(`/orgs/${orgId}/projects`),
      api<Member[]>(`/orgs/${orgId}/members`),
      api<GitHubOverview>(`/orgs/${orgId}/github`),
      api<EvalScore[]>(`/orgs/${orgId}/eval-alerts`),
    ]);
  } catch (err) {
    handlePageError(err, path);
  }
  const org = me.organizations.find((o) => o.id === orgId);
  if (!org) notFound();

  return (
    <>
      <h1>{org.name}</h1>
      {alerts.length > 0 && (
        <p role="alert" className="error">
          Evaluation regression: {alerts.length === 1 ? "a score" : `${alerts.length} scores`}{" "}
          dropped by more than 10%. <Link href={`${path}/evals`}>Review</Link>
        </p>
      )}
      <section className="card">
        <h2>Projects</h2>
        {projects.length === 0 ? (
          <p className="empty">No projects yet.</p>
        ) : (
          <ul className="list" aria-label="Projects">
            {projects.map((p) => (
              <li key={p.id}>
                <Link href={`${path}/projects/${p.id}`}>{p.name}</Link>
                <span className="tag">{p.status}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {CAN_WRITE.has(org.role) && <CreateProjectForm orgId={orgId} />}
      <p>
        <Link href={`/orgs/${orgId}/approvals`}>Approvals</Link> ·{" "}
        <Link href={`/orgs/${orgId}/evals`}>Evaluations</Link>
        {CAN_WRITE.has(org.role) && (
          <>
            {" "}
            · <Link href={`/orgs/${orgId}/costs`}>Costs</Link>
          </>
        )}
      </p>
      {["owner", "admin", "approver"].includes(org.role) && <PauseAllButton orgId={orgId} />}
      <section className="card" aria-label="GitHub">
        <h2>GitHub</h2>
        {!github.configured ? (
          <p className="empty">
            The GitHub App is not configured on this server yet (see docs/github-app.md).
          </p>
        ) : github.installations.length === 0 ? (
          <p className="empty">Not connected.</p>
        ) : (
          <ul className="list" aria-label="GitHub installations">
            {github.installations.map((i) => (
              <li key={i.id}>
                <span>{i.accountLogin}</span>
                <span className="tag">{i.suspended ? "suspended" : "connected"}</span>
              </li>
            ))}
          </ul>
        )}
        {github.configured && CAN_WRITE.has(org.role) && (
          <ConnectGitHubButton orgId={orgId} again={github.installations.length > 0} />
        )}
      </section>
      <section className="card">
        <h2>Members</h2>
        <table>
          <thead>
            <tr>
              <th>Email</th>
              <th>Name</th>
              <th>Role</th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.userId}>
                <td>{m.email}</td>
                <td>{m.name}</td>
                <td>{m.role}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
