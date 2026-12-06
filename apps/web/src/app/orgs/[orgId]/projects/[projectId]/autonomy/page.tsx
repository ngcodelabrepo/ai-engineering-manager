import Link from "next/link";
import { api, handlePageError, type AutonomyView, type Me } from "../../../../../../lib/api";
import { AutonomySettingsForm, KillSwitch } from "../../../../../autonomy-buttons";

export const dynamic = "force-dynamic";

/** MB-8: when this project's changes may merge without a person. */
export default async function AutonomyPage({
  params,
}: {
  params: Promise<{ orgId: string; projectId: string }>;
}) {
  const { orgId, projectId } = await params;
  const path = `/orgs/${orgId}/projects/${projectId}/autonomy`;
  let a: AutonomyView, me: Me;
  try {
    [a, me] = await Promise.all([
      api<AutonomyView>(`/orgs/${orgId}/projects/${projectId}/autonomy`),
      api<Me>("/me"),
    ]);
  } catch (err) {
    handlePageError(err, path);
  }
  const role = me.organizations.find((o) => o.id === orgId)?.role ?? "";
  const status = !a.enabled ? "off" : a.paused ? "paused" : "on";

  return (
    <>
      <p>
        <Link href={`/orgs/${orgId}/projects/${projectId}`}>← Back to project</Link>
      </p>
      <h1>
        Autonomous mode{" "}
        <span className={`tag ${status === "on" ? "risk-low" : ""}`} data-testid="autonomy-status">
          {status}
        </span>
      </h1>
      {a.paused && (
        <p className="error">
          Paused{a.pauseReason ? `: ${a.pauseReason}` : ""}
          {a.pausedAt && <> ({new Date(a.pausedAt).toLocaleString()})</>}. Nothing merges on its
          own.
        </p>
      )}
      <section className="card" aria-label="Conditions">
        <h2>When a change merges without a person</h2>
        <p className="empty">
          Every one of these, otherwise an approver decides (and sees which one failed):
        </p>
        <ul>
          <li>
            every quality gate passes on the exact commit, and nothing was waived by a person;
          </li>
          <li>the reviewer did not ask for a person;</li>
          <li>
            the change risk is <strong>low</strong> (
            <Link href={`/orgs/${orgId}/projects/${projectId}/risk`}>rules</Link>);
          </li>
          <li>
            the implementer&apos;s role and model have a real-model evaluation score of at least{" "}
            <strong>{Math.round(a.minEvalScore * 100)}%</strong>, no older than {a.evalMaxAgeDays}{" "}
            days;
          </li>
          <li>
            fewer than <strong>{a.dailyLimit}</strong> automatic merges in the last 24 hours (
            {a.autoMergesLast24h} so far).
          </li>
        </ul>
        <p className="empty">
          The merge still goes through GitHub with the exact commit, so branch protection always
          applies; if GitHub refuses, a person takes over. Every automatic merge is in the audit log
          and notifies the approvers.
        </p>
      </section>

      {a.enabled && ["owner", "admin", "approver"].includes(role) && (
        <section className="card">
          <h2>Kill switch</h2>
          <KillSwitch
            orgId={orgId}
            projectId={projectId}
            paused={a.paused}
            canResume={role === "owner"}
          />
        </section>
      )}

      {role === "owner" && (
        <section className="card">
          <h2>Settings</h2>
          <p className="empty">Turning it on or changing its limits needs multi-factor sign-in.</p>
          <AutonomySettingsForm
            orgId={orgId}
            projectId={projectId}
            enabled={a.enabled}
            dailyLimit={a.dailyLimit}
            minEvalScore={a.minEvalScore}
            evalMaxAgeDays={a.evalMaxAgeDays}
          />
        </section>
      )}

      <section className="card" aria-label="Automatic merges">
        <h2>Recent automatic merges</h2>
        {a.recent.length === 0 ? (
          <p className="empty">None yet.</p>
        ) : (
          <ul className="list">
            {a.recent.map((r) => (
              <li key={r.id}>
                <Link href={`/orgs/${orgId}/ticket-runs/${r.ticketRunId}`}>
                  {r.key}: {r.title} (#{r.prNumber})
                </Link>
                <span>
                  <span className="tag">{r.status}</span>{" "}
                  {r.decidedAt && new Date(r.decidedAt).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
