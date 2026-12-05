import Link from "next/link";
import { api, handlePageError, type Me, type Plan, type PlanTicket } from "../../../../../lib/api";
import { RefreshWhileGenerating } from "../../../../refresh";
import { DependencyEditor } from "./dependencies";
import { RunTicketButton } from "./run-button";
import { UnblockButton } from "./unblock-button";

export const dynamic = "force-dynamic";

const LISTS = [
  ["Acceptance criteria", "acceptanceCriteria"],
  ["Deliverables", "deliverables"],
  ["Testing requirements", "testingRequirements"],
  ["Review requirements", "reviewRequirements"],
  ["Required skills", "requiredSkills"],
] as const;

/** Plan view (spec Part 8): milestones, epics and tickets from the locked architecture. */
export default async function PlanPage({
  params,
}: {
  params: Promise<{ orgId: string; planId: string }>;
}) {
  const { orgId, planId } = await params;
  const path = `/orgs/${orgId}/plans/${planId}`;
  let plan: Plan, me: Me;
  try {
    [plan, me] = await Promise.all([api<Plan>(`/orgs/${orgId}/plans/${planId}`), api<Me>("/me")]);
  } catch (err) {
    handlePageError(err, path);
  }
  const role = me.organizations.find((o) => o.id === orgId)?.role ?? "";
  const canEdit = ["owner", "admin"].includes(role) && plan.status === "ready";
  const keys = plan.tickets.map((t) => t.key);
  const critical = plan.tickets.filter((t) => t.onCriticalPath).map((t) => t.key);

  return (
    <>
      <p>
        <Link href={`/orgs/${orgId}/projects/${plan.projectId}`}>← Back to project</Link>
      </p>
      <h1>Plan {plan.number}</h1>
      <p>
        <span className="tag">{plan.status === "ready" ? "current" : plan.status}</span>{" "}
        {plan.architectureVersion && (
          <Link href={`/orgs/${orgId}/architecture/${plan.architectureVersion.id}`}>
            From locked architecture version {plan.architectureVersion.number}
          </Link>
        )}
      </p>
      {plan.status === "generating" && (
        <section className="card">
          <p>The Project Manager is planning. This page updates by itself.</p>
          <RefreshWhileGenerating />
        </section>
      )}
      {plan.status === "failed" && (
        <section className="card">
          <p role="alert" className="error">
            Planning failed: {plan.error}
          </p>
        </section>
      )}
      {plan.summary && (
        <section className="card">
          <h2>Summary</h2>
          <p>{plan.summary}</p>
          {critical.length > 0 && <p>Critical path: {critical.join(" → ")}</p>}
        </section>
      )}

      {plan.milestones.map((m) => (
        <section key={m.id} className="card" aria-label={`Milestone ${m.key}`}>
          <h2>
            {m.key}: {m.title}
          </h2>
          <p className="empty">{m.goal}</p>
          {plan.epics
            .filter((e) => e.milestoneKey === m.key)
            .map((e) => (
              <div key={e.id}>
                <h3>
                  {e.key}: {e.title}
                </h3>
                <p className="empty">{e.description}</p>
                <div className="scroll">
                  <table aria-label={`Tickets in ${e.key}`}>
                    <thead>
                      <tr>
                        <th scope="col">Ticket</th>
                        <th scope="col">Status</th>
                        <th scope="col">Priority</th>
                        <th scope="col">Complexity</th>
                        <th scope="col">Agent</th>
                        <th scope="col">Depends on</th>
                        <th scope="col">Agent run</th>
                      </tr>
                    </thead>
                    <tbody>
                      {plan.tickets
                        .filter((t) => t.epicKey === e.key)
                        .map((t) => (
                          <TicketRow
                            key={t.id}
                            t={t}
                            orgId={orgId}
                            planId={planId}
                            keys={keys}
                            canEdit={canEdit}
                          />
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
        </section>
      ))}
    </>
  );
}

function TicketRow({
  t,
  orgId,
  planId,
  keys,
  canEdit,
}: {
  t: PlanTicket;
  orgId: string;
  planId: string;
  keys: string[];
  canEdit: boolean;
}) {
  return (
    <tr data-testid={`ticket-${t.key}`}>
      <th scope="row">
        <details>
          <summary>
            {t.key}: {t.title}
            {t.onCriticalPath && <span className="tag">critical path</span>}
          </summary>
          <p>{t.description}</p>
          <p>
            <strong>Business context:</strong> {t.businessContext}
          </p>
          <p>
            <strong>Technical context:</strong> {t.technicalContext}
          </p>
          <p className="empty">
            Service: {t.service}
            {t.parentKey ? ` · Parent: ${t.parentKey}` : ""}
            {t.userStoryIds.length ? ` · Stories: ${t.userStoryIds.join(", ")}` : ""}
          </p>
          {LISTS.map(([label, field]) =>
            t[field].length ? (
              <div key={field}>
                <strong>{label}</strong>
                <ul>
                  {t[field].map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}
        </details>
      </th>
      <td data-testid="ticket-status">{t.status.replace("_", " ")}</td>
      <td>{t.priority}</td>
      <td>{t.complexity}</td>
      <td>{t.assignedRole.replaceAll("_", " ")}</td>
      <td>
        <span data-testid="ticket-depends">{t.dependsOn.join(", ") || "none"}</span>
        {canEdit && (
          <DependencyEditor
            orgId={orgId}
            planId={planId}
            ticketKey={t.key}
            dependsOn={t.dependsOn}
            candidates={keys}
          />
        )}
      </td>
      <td>
        <p>
          <Link href={`/orgs/${orgId}/tickets/${t.id}`} data-testid="trace">
            trace
          </Link>
        </p>
        {t.latestRun && (
          <p>
            <Link href={`/orgs/${orgId}/ticket-runs/${t.latestRun.id}`} data-testid="run-status">
              {t.latestRun.status.replace("_", " ")}
            </Link>
            {t.latestRun.prUrl && (
              <>
                {" · "}
                <a href={t.latestRun.prUrl}>pull request</a>
              </>
            )}
          </p>
        )}
        {canEdit && t.status === "ready" && (
          <RunTicketButton orgId={orgId} planId={planId} ticketId={t.id} ticketKey={t.key} />
        )}
        {canEdit && t.status === "blocked" && (
          <UnblockButton
            orgId={orgId}
            ticketId={t.id}
            ticketKey={t.key}
            returnTo={`/orgs/${orgId}/plans/${planId}`}
          />
        )}
      </td>
    </tr>
  );
}
