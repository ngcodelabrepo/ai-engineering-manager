# Autonomous mode (MB-8)

In Supervised mode ([merge.md](merge.md)) a person approves every merge. In **autonomous mode** the
platform may approve a merge itself, but only when **every** condition below holds. Otherwise the
approval request goes to a person as usual, with the reasons autonomous mode left it to them.

It is **off** by default, and is set per project.

## Conditions

1. Every quality gate passes on the exact commit: tests, QA, CI and the independent review.
2. **Nothing was waived**: no review comment was waived by a person on this run.
3. The reviewer did not ask for a person (`humanApprovalRequired`).
4. The **change risk** at this commit is **low** ([risk.md](risk.md)).
5. The implementer's **role and model** have a recent **real-model** evaluation score at or above the
   project's threshold. "Recent" means within the project's age limit. The default threshold is 80% within 14 days ([evals.md](evals.md)).
   The latest score counts, so a regression blocks it. Scripted runs never count.
6. Fewer than the **daily limit** of automatic merges in the last 24 hours (default 3).

The limit is checked while holding a lock on the project's settings, so two runs can't both slip
under it.

## The merge itself

An automatic approval goes through the **same merge path** as a person's (MA-13):

- the gates are re-checked;
- the pull request's live head must still be the approved commit;
- GitHub's merge API is called with that `sha`, so **branch protection always applies**.

If GitHub refuses (required checks, required reviews, conflicts), the request becomes `refused`.
The approvers are notified: "Automatic merge refused … A person needs to look at it". From there
a person retries or rejects as usual. The merge commit says it was "Approved-by: AIEM autonomous mode".

Every automatic merge is **audited**: `merge.auto_approved` with the conditions (risk, role,
model, score, count against the limit), then `merge.completed` by `system:autonomy`. It is also
**notified** to the approvers (`auto_merged`; inbox and email by default).

## Who can do what

| Action                                     | Who                                       | MFA                         |
| ------------------------------------------ | ----------------------------------------- | --------------------------- |
| Turn it on or off, change the limits       | owner (`autonomy:manage`)                 | yes                         |
| **Pause** a project (kill switch)          | owner, admin, approver (`autonomy:pause`) | no: stopping is always safe |
| **Pause all** projects of the organisation | owner, admin, approver                    | no                          |
| Resume after a pause                       | owner                                     | yes                         |

A plain project edit can't switch a project into or out of autonomous mode. The project's
`autonomyMode` follows these settings only.

## Where

- **Project → Autonomous mode**: status (off / on / paused), the conditions with the project's
  numbers, the kill switch, the owner's settings, and recent automatic merges.
- **Organisation page**: Pause all autonomous merges.
- **Approvals and the run page**: an `auto` tag, and _why autonomous mode left it to a person_.

## API

| Method | Path                                                                                | Permission              |
| ------ | ----------------------------------------------------------------------------------- | ----------------------- |
| GET    | `/api/v1/orgs/:orgId/projects/:projectId/autonomy`                                  | `project:read`          |
| PUT    | same, `{ enabled, dailyLimit (1-50), minEvalScore (0.5-1), evalMaxAgeDays (1-90) }` | `autonomy:manage` (MFA) |
| POST   | `…/autonomy/pause` `{ reason }`                                                     | `autonomy:pause`        |
| POST   | `…/autonomy/resume`                                                                 | `autonomy:manage` (MFA) |
| POST   | `/api/v1/orgs/:orgId/autonomy/pause-all` `{ reason }`                               | `autonomy:pause`        |

## Before turning it on

Run a real-model evaluation of the implementer role you use (Evaluations → `sample-todo`). Without
a recent score at or above the threshold, nothing merges on its own.
