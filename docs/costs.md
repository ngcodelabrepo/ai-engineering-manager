# Costs and budget alerts (MB-2)

**Costs** on the organisation page (owners and admins) shows what model calls cost in a month,
against the monthly cap.

- **Monthly cap**: shows what was spent, what is reserved for calls still in flight (that amount
  counts against the cap too), what is left, the percentage used, and the thresholds reached
  this month.
- **Breakdowns**: by day, by project, by role, by model and for the most expensive tickets.
  Every breakdown adds up to the ledger (`gateway.model_invocations`) to the cent.
  - **Implementation and fix-cycle** calls run under their ticket run, so they count towards
    the ticket's assigned role (for example `backend_developer`) and its project.
  - **Architecture, planning and review** calls run as agent runs, so they count towards that
    role (for example `code_reviewer`) and the run's project.
  - Anything else is listed as unattributed or "Not linked to a project".
- **Earlier months**: use the arrows next to the month.

## Alerts

The gateway records each threshold once per organisation and month, in the audit log as
`budget.threshold_reached`:

| Threshold | Audit log | Notification (owner, `budget:change`) |
| --------- | --------- | ------------------------------------- |
| 50%       | yes       | no                                    |
| 80%       | yes       | yes                                   |
| 100%      | yes       | yes                                   |

The 100% alert also fires when a call is **refused by the monthly cap**, even if settled spend is
still slightly below it, because that is the moment work stops. The notification links to this
page and says how to raise the cap (`AIEM_BUDGET_MONTHLY_USD`). See [notifications.md](notifications.md)
for inbox and email settings.

## API

`GET /api/v1/orgs/:orgId/costs?month=YYYY-MM` (`audit:read`: owner, admin).
