/**
 * Spending limits in USD (owner decision, 2 Dec 2026: US$10/month, US$1/run, US$5/ticket).
 * Set in .env; the Anthropic Console's prepaid credits (auto-reload off) are the outer limit.
 */
export interface BudgetLimits {
  monthlyUsd: number;
  perRunUsd: number;
  perTicketUsd: number;
}

export const DEFAULT_LIMITS: BudgetLimits = { monthlyUsd: 10, perRunUsd: 1, perTicketUsd: 5 };

/** Calls whose budget-fitted max_tokens would fall below this are refused instead. */
export const MIN_OUTPUT_TOKENS = 1024;

/** Reported once each per organisation and month. */
export const ALERT_THRESHOLDS = [50, 80, 100] as const;

export function limitsFromEnv(env: NodeJS.ProcessEnv = process.env): BudgetLimits {
  const read = (name: string, fallback: number): number => {
    const raw = env[name];
    if (raw === undefined || raw === "") return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number`);
    return n;
  };
  return {
    monthlyUsd: read("AIEM_BUDGET_MONTHLY_USD", DEFAULT_LIMITS.monthlyUsd),
    perRunUsd: read("AIEM_BUDGET_RUN_USD", DEFAULT_LIMITS.perRunUsd),
    perTicketUsd: read("AIEM_BUDGET_TICKET_USD", DEFAULT_LIMITS.perTicketUsd),
  };
}

/** "YYYY-MM" (UTC) and the month's UTC start. */
export function monthOf(d: Date): { key: string; start: Date } {
  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  return { key: start.toISOString().slice(0, 7), start };
}
