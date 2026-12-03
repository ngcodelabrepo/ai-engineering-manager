# Merging (Supervised mode)

Only the platform merges agent pull requests, and in Supervised mode it merges only after a human approves.

## How a merge happens

1. When every quality gate passes for a run's **current head commit**, the merge service opens an
   **approval request** tied to that exact commit (`headSha`). It shows on **Approvals**
   (`/orgs/:orgId/approvals`) and on the run page.
2. If anything changes first (a new commit, a gate going red, the review going stale), the
   request is marked **superseded** and a new one is opened when the gates pass again.
3. An **owner or approver with MFA** approves (with an optional note) or rejects (note required;
   the ticket becomes `blocked`). The decision, the person and the time are recorded and audited
   (`merge.approved`, `merge.rejected`).
4. Before calling GitHub, the service checks again that:
   - the run is still `pr_opened` and its head is the approved commit;
   - every gate still passes;
   - the live pull request is open and its head on GitHub is the approved commit.
5. It calls GitHub's merge API with `sha` set to the approved commit and the **squash** method.
   GitHub rejects the call if the head has moved.
6. On success the request, the run and the ticket become `merged`, the agent branch is deleted
   (best effort), and dependent tickets in the plan become ready (`merge.completed` is audited).

## Branch protection is never bypassed

The platform merges through GitHub's normal merge endpoint, so branch protection, required checks
and required reviews still apply. It never edits protection rules and never uses admin overrides.
If GitHub refuses, the request becomes **refused** with GitHub's reason. Fix the cause (for example,
let the required check finish), then press **Try the merge again**. Retrying is always manual.

Recommended: add `aiem/quality-gates` as a required status check on the default branch (see
[branch-protection.md](branch-protection.md)), so GitHub enforces the platform's gates as well.

## API

| Method | Path                                                    | Permission            |
| ------ | ------------------------------------------------------- | --------------------- |
| GET    | `/api/v1/orgs/:orgId/merge-requests?status=`            | `project:read`        |
| GET    | `/api/v1/orgs/:orgId/ticket-runs/:runId/merge-requests` | `project:read`        |
| POST   | `/api/v1/orgs/:orgId/merge-requests/:id/approve`        | `merge:approve` (MFA) |
| POST   | `/api/v1/orgs/:orgId/merge-requests/:id/reject`         | `merge:approve` (MFA) |
| POST   | `/api/v1/orgs/:orgId/merge-requests/:id/retry`          | `merge:approve` (MFA) |
