import Link from "next/link";
import { api, handlePageError, type CostView } from "../../../../lib/api";

export const dynamic = "force-dynamic";

const usd = (n: number) => `US$${n.toFixed(n > 0 && n < 0.01 ? 4 : 2)}`;

function shift(month: string, by: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}

/** A share-of-total bar, drawn with plain CSS. */
function Bar({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.max(1, Math.round((value / max) * 100)) : 0;
  return (
    <span className="bar" aria-hidden="true">
      <span style={{ width: `${pct}%` }} />
    </span>
  );
}

function Breakdown(props: {
  title: string;
  rows: { label: React.ReactNode; usd: number; calls: number }[];
}) {
  const max = Math.max(0, ...props.rows.map((r) => r.usd));
  return (
    <section className="card" aria-label={props.title}>
      <h2>{props.title}</h2>
      {props.rows.length === 0 ? (
        <p className="empty">Nothing spent.</p>
      ) : (
        <table>
          <tbody>
            {props.rows.map((r, i) => (
              <tr key={i}>
                <td>{r.label}</td>
                <td className="num">{usd(r.usd)}</td>
                <td className="num empty">{r.calls} calls</td>
                <td className="wide">
                  <Bar value={r.usd} max={max} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** MB-2: what model calls cost this month, against the monthly cap. */
export default async function CostsPage({
  params,
  searchParams,
}: {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<{ month?: string }>;
}) {
  const { orgId } = await params;
  const { month } = await searchParams;
  const path = `/orgs/${orgId}/costs`;
  let c: CostView;
  try {
    c = await api<CostView>(
      `/orgs/${orgId}/costs${month ? `?month=${encodeURIComponent(month)}` : ""}`,
    );
  } catch (err) {
    handlePageError(err, path);
  }
  const used = c.usedPct ?? 0;
  const level = used >= 100 ? "error" : used >= 80 ? "warn" : "";
  const thisMonth = new Date().toISOString().slice(0, 7);

  return (
    <>
      <p>
        <Link href={`/orgs/${orgId}`}>← Back to organisation</Link>
      </p>
      <h1>Costs</h1>
      <p>
        <Link href={`${path}?month=${shift(c.month, -1)}`}>← {shift(c.month, -1)}</Link> ·{" "}
        <strong>{c.month}</strong>
        {c.month < thisMonth && (
          <>
            {" "}
            · <Link href={`${path}?month=${shift(c.month, 1)}`}>{shift(c.month, 1)} →</Link>
          </>
        )}
      </p>

      <section className="card" aria-label="Budget">
        <h2>Monthly cap</h2>
        <p className={level}>
          <strong data-testid="spent">{usd(c.spentUsd)}</strong> of {usd(c.limits.monthlyUsd)} spent
          {c.reservedUsd > 0 && <> (+{usd(c.reservedUsd)} reserved for calls in flight)</>} ·{" "}
          <span data-testid="used-pct">{c.usedPct === null ? "no cap" : `${c.usedPct}%`}</span> ·{" "}
          {usd(c.remainingUsd)} left · {c.calls} calls
        </p>
        <span
          className={`bar big ${level}`}
          role="img"
          aria-label={`${used}% of the monthly cap used`}
        >
          <span style={{ width: `${Math.min(100, used)}%` }} />
        </span>
        <p className="empty">
          {c.live
            ? "Model calls are ON (real cost)."
            : "Model calls are OFF: fake model, nothing is charged."}{" "}
          Caps: US$
          {c.limits.perRunUsd} per run, US${c.limits.perTicketUsd} per ticket. Alerts at 80% and
          100% notify the owner.
        </p>
        {c.alerts.length > 0 && (
          <p>
            Thresholds reached:{" "}
            {c.alerts.map((a) => (
              <span key={a.thresholdPct} className={`tag ${a.thresholdPct >= 100 ? "error" : ""}`}>
                {a.thresholdPct}% on {new Date(a.createdAt).toLocaleDateString()}
              </span>
            ))}
          </p>
        )}
      </section>

      <Breakdown
        title="By day"
        rows={c.byDay.map((d) => ({ label: d.day, usd: Number(d.usd), calls: Number(d.calls) }))}
      />
      <Breakdown
        title="By project"
        rows={c.byProject.map((p) => ({
          label: p.projectId ? (
            <Link href={`/orgs/${orgId}/projects/${p.projectId}`}>{p.name}</Link>
          ) : (
            p.name
          ),
          usd: p.usd,
          calls: p.calls,
        }))}
      />
      <Breakdown
        title="By role"
        rows={c.byRole.map((r) => ({
          label: r.role.replaceAll("_", " "),
          usd: r.usd,
          calls: r.calls,
        }))}
      />
      <Breakdown
        title="By model"
        rows={c.byModel.map((m) => ({
          label: <code>{m.model}</code>,
          usd: Number(m.usd),
          calls: Number(m.calls),
        }))}
      />
      <Breakdown
        title="Top tickets"
        rows={c.byTicket.map((t) => ({
          label: t.ticketId ? (
            <Link href={`/orgs/${orgId}/tickets/${t.ticketId}`}>ticket trace</Link>
          ) : (
            "–"
          ),
          usd: Number(t.usd),
          calls: Number(t.calls),
        }))}
      />
    </>
  );
}
