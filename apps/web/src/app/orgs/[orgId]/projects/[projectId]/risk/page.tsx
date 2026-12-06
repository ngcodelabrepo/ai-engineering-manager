import Link from "next/link";
import { api, handlePageError, type Me, type RiskRules } from "../../../../../../lib/api";
import { RiskRulesForm } from "./form";

export const dynamic = "force-dynamic";

/** MB-7: what makes a change to this project low, medium or high risk. */
export default async function RiskRulesPage({
  params,
}: {
  params: Promise<{ orgId: string; projectId: string }>;
}) {
  const { orgId, projectId } = await params;
  const path = `/orgs/${orgId}/projects/${projectId}/risk`;
  let data: { rules: RiskRules; custom: boolean }, me: Me;
  try {
    [data, me] = await Promise.all([
      api<{ rules: RiskRules; custom: boolean }>(`/orgs/${orgId}/projects/${projectId}/risk-rules`),
      api<Me>("/me"),
    ]);
  } catch (err) {
    handlePageError(err, path);
  }
  const role = me.organizations.find((o) => o.id === orgId)?.role ?? "";
  const canEdit = ["owner", "approver"].includes(role);
  const { rules } = data;

  return (
    <>
      <p>
        <Link href={`/orgs/${orgId}/projects/${projectId}`}>← Back to project</Link>
      </p>
      <h1>Change risk rules</h1>
      <p className="empty">
        Every pull request is rated low, medium or high from what it touches, its size and the
        ticket&apos;s complexity; the highest rule wins.{" "}
        {data.custom ? "This project has its own rules." : "Platform defaults."} Only low-risk
        changes may ever merge on their own (autonomous mode).
      </p>

      <section className="card" aria-label="Patterns">
        <h2>What it touches</h2>
        <table>
          <tbody>
            {rules.patterns.map((p) => (
              <tr key={p.name}>
                <td>
                  <span className={`tag risk-${p.level}`}>{p.level}</span> {p.name}
                </td>
                <td>
                  <code>{p.globs.join("  ")}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="card" aria-label="Size and complexity">
        <h2>Size and complexity</h2>
        <p>
          Lines changed: medium above {rules.size.mediumLines}, high above {rules.size.highLines}.
          Files changed: medium above {rules.size.mediumFiles}, high above {rules.size.highFiles}.
        </p>
        <p>
          Ticket complexity: low → {rules.complexity.low}, medium → {rules.complexity.medium}, high
          → {rules.complexity.high}.
        </p>
      </section>
      {canEdit && (
        <section className="card">
          <h2>Edit</h2>
          <p className="empty">
            Globs match the whole path: <code>*</code> within a folder, <code>**</code> across
            folders. Saving needs multi-factor sign-in.
          </p>
          <RiskRulesForm
            orgId={orgId}
            projectId={projectId}
            json={JSON.stringify(rules, null, 2)}
            custom={data.custom}
          />
        </section>
      )}
    </>
  );
}
