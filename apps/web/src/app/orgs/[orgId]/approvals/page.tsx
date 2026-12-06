import Link from "next/link";
import { api, handlePageError, type Me, type MergeRequest } from "../../../../lib/api";
import { MergeDecision } from "../../../merge-buttons";

export const dynamic = "force-dynamic";

/** Supervised mode: every agent pull request waits here for an approver once its gates pass. */
export default async function ApprovalsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const path = `/orgs/${orgId}/approvals`;
  let requests: MergeRequest[], me: Me;
  try {
    [requests, me] = await Promise.all([
      api<MergeRequest[]>(`/orgs/${orgId}/merge-requests`),
      api<Me>("/me"),
    ]);
  } catch (err) {
    handlePageError(err, path);
  }
  const role = me.organizations.find((o) => o.id === orgId)?.role ?? "";
  const canDecide = ["owner", "approver"].includes(role);
  const open = requests.filter((r) => r.status === "pending" || r.status === "refused");
  const done = requests.filter((r) => !open.includes(r));

  return (
    <>
      <p>
        <Link href={`/orgs/${orgId}`}>← Back to organisation</Link>
      </p>
      <h1>Approvals</h1>
      <p className="empty">
        Pull requests whose quality gates all passed. Approving merges exactly the commit shown,
        through GitHub, which still applies its branch protection.
      </p>
      {open.length === 0 && <p className="empty">Nothing waiting.</p>}
      {open.map((r) => (
        <section key={r.id} className="card" aria-label={`Approval ${r.ticket?.key}`}>
          <h2>
            {r.ticket?.key}: {r.ticket?.title}
          </h2>
          <p>
            <span className="tag">{r.status}</span>{" "}
            {r.run?.prUrl && <a href={r.run.prUrl}>Pull request #{r.prNumber}</a>} · commit{" "}
            <code>{r.headSha.slice(0, 7)}</code> ·{" "}
            <Link href={`/orgs/${orgId}/ticket-runs/${r.ticketRunId}`}>gates and review</Link>
          </p>
          {r.error && <p className="error">{r.error}</p>}
          {r.auto && (
            <p>
              <span className="tag">auto</span> Autonomous mode approved it; the merge was refused,
              so it needs you.
            </p>
          )}
          {r.autoSkipped && (
            <p className="empty">Autonomous mode left this to you: {r.autoSkipped}.</p>
          )}
          {canDecide && (
            <MergeDecision orgId={orgId} requestId={r.id} status={r.status} returnTo={path} />
          )}
        </section>
      ))}
      {done.length > 0 && (
        <section className="card">
          <h2>Decided</h2>
          <ul className="list">
            {done.map((r) => (
              <li key={r.id}>
                <span>
                  {r.ticket?.key}: {r.ticket?.title} <code>{r.headSha.slice(0, 7)}</code>
                </span>
                <span className="tag">{r.status}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
