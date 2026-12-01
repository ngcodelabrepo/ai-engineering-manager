import Link from "next/link";
import { api, handlePageError, type Me } from "../lib/api";
import { getViewer } from "../lib/session";
import { CreateOrgForm } from "./forms";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const viewer = await getViewer();
  if (!viewer) {
    return (
      <section className="card hero">
        <h1>AI Engineering Manager</h1>
        <p>Plan, build, review and ship software with a team of AI agents, under your control.</p>
        {/* Plain <a>: /auth/login is handled by the Auth0 proxy, not the React router. */}
        <a className="button" href="/auth/login">
          Log in
        </a>
      </section>
    );
  }

  let me: Me;
  try {
    me = await api<Me>("/me");
  } catch (err) {
    handlePageError(err, "/");
  }

  return (
    <>
      <section className="card">
        <h2>Your organisations</h2>
        {me.organizations.length === 0 ? (
          <p className="empty">You don&apos;t belong to an organisation yet. Create one below.</p>
        ) : (
          <ul className="list">
            {me.organizations.map((org) => (
              <li key={org.id}>
                <Link href={`/orgs/${org.id}`}>{org.name}</Link>
                <span className="tag">{org.role}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <CreateOrgForm />
    </>
  );
}
