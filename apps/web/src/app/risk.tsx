import type { RiskView } from "../lib/api";

/** MB-7: a pull request's change risk with the reasons for it. */
export function RiskSummary({ risk, compact = false }: { risk: RiskView; compact?: boolean }) {
  const size =
    risk.linesChanged === null
      ? `${risk.files} file(s)`
      : `${risk.files} file(s), ${risk.linesChanged} line(s) changed`;
  return (
    <div aria-label="Change risk">
      <p>
        Change risk{" "}
        <span className={`tag risk-${risk.level}`} data-testid="risk-level">
          {risk.level}
        </span>{" "}
        <span className="empty">
          {size} · commit <code>{risk.headSha.slice(0, 7)}</code>
        </span>
      </p>
      {risk.reasons.length === 0 ? (
        !compact && <p className="empty">Nothing risky touched: ordinary code, small change.</p>
      ) : (
        <ul>
          {risk.reasons.map((r) => (
            <li key={r.rule}>
              <span className={`tag risk-${r.level}`}>{r.level}</span> {r.rule}: {r.detail}
            </li>
          ))}
        </ul>
      )}
      {risk.note && <p className="empty">{risk.note}</p>}
    </div>
  );
}
