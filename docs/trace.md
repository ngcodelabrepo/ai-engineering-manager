# Ticket trace and live run log (MA-15)

## Ticket trace

Open **trace** next to any ticket on the plan page, or **Ticket trace** on a run page
(`/orgs/:orgId/tickets/:ticketId`). One page shows:

- **Ticket**: status, role, complexity and priority, the linked repository, the description and the acceptance criteria.
- **Costs**: everything spent on the ticket, split into implementation, review and other, with
  model calls, tokens and a breakdown per model.
- **Runs** (newest first), each with:
  - the agent's model and effort, and the branch;
  - the **pull request** and the **commits** (fetched from GitHub when the page loads);
  - the platform's test result;
  - fix cycles;
  - **review history**: each round's outcome, reviewer model and tier, cost and comments;
  - merge requests.
- **Live log** for a run that is still working.
- **Timeline**: what happened and who did it, in order. It comes from the audit log but shows
  only the action and actor; payloads stay in the audit log for auditors.

If GitHub can't be reached, the commits are replaced by a short note, and the rest of the page
still loads.

## Live run log

While an agent works, the platform writes the run's log (the last 60 KB) to the database about
once a second. Sandbox output now streams into it as it arrives: the agent runner's output, the
test command and the push. The run page and the ticket trace poll it every 2 seconds, keep the
view scrolled to the end (unless you scroll up), and refresh the page once the run settles.
This covers the first implementation and any fix cycle.

## API

| Method | Path                                          | Permission     |
| ------ | --------------------------------------------- | -------------- |
| GET    | `/api/v1/orgs/:orgId/tickets/:ticketId/trace` | `project:read` |
| GET    | `/api/v1/orgs/:orgId/ticket-runs/:runId/log`  | `project:read` |

The GitHub App reads a pull request's commits with `pull_requests: read`, which it already has.
