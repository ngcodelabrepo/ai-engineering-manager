import Link from "next/link";
import { notFound } from "next/navigation";
import { api, handlePageError, type Me, type Member, type Project } from "../../../lib/api";
import { CreateProjectForm } from "../../forms";

export const dynamic = "force-dynamic";

const CAN_WRITE = new Set(["owner", "admin"]);

export default async function OrgPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const path = `/orgs/${orgId}`;
  let me: Me, projects: Project[], members: Member[];
  try {
    [me, projects, members] = await Promise.all([
      api<Me>("/me"),
      api<Project[]>(`/orgs/${orgId}/projects`),
      api<Member[]>(`/orgs/${orgId}/members`),
    ]);
  } catch (err) {
    handlePageError(err, path);
  }
  const org = me.organizations.find((o) => o.id === orgId);
  if (!org) notFound();

  return (
    <>
      <h1>{org.name}</h1>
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
