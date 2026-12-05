# Notifications (MB-1)

The platform tells the people who can act when something needs them. Each notification goes to the
web inbox (the **Notifications** link in the header) and, if that person wants it, by email.

## Who is told

| Event                 | Sent when                                                     | Who (by permission)              | Email by default |
| --------------------- | ------------------------------------------------------------- | -------------------------------- | ---------------- |
| Merge needs approval  | Every gate passed and an approval request opened              | `merge:approve`: owner, approver | yes              |
| Ticket escalated      | The fix loop gave up and the ticket is blocked                | `project:write`: owner, admin    | yes              |
| Evaluation regression | A score dropped more than 10%                                 | `models:manage`: owner           | yes              |
| Run failed            | An agent run failed or timed out                              | `project:write`: owner, admin    | no (inbox only)  |
| Budget threshold      | Spend reaches 80% or 100% of the monthly cap (sent from MB-2) | `budget:change`: owner           | yes              |

- Nobody is told twice about the same event.
- Each person chooses per organisation and per event whether it goes to their **inbox**, their
  **email**, both or neither. Settings are on the Notifications page.
- People read and clear only their own notifications.

## What notifications contain

- Each one has a title, one or two sentences and a link to the page where you act.
- The platform writes them from ticket keys, titles and short reasons, never from code or diffs.
- As a safety net, anything shaped like a credential (API keys, GitHub tokens, JWTs, private keys,
  `password=` and similar) is replaced with `[redacted]`. Text is also capped in length.
- A failure to notify, or to send an email, never fails the run or merge that caused it. Email
  errors are recorded on the notification.

## Email

Email is off unless `SMTP_URL` is set. For local work, `docker compose up` starts **Mailpit**: point
`SMTP_URL=smtp://127.0.0.1:1025` at it and read the mail at http://localhost:8025. For real email,
use your provider's SMTP URL. Its password counts as a secret: keep it in `.env` or GitHub Secrets.
`SMTP_FROM` sets the sender, and `APP_BASE_URL` sets the address used in links.

Evaluation runs' failed tickets also appear as "run failed" in the inbox. That is inbox only by default.

## API

| Method   | Path                                                              | Who                             |
| -------- | ----------------------------------------------------------------- | ------------------------------- |
| GET      | `/api/v1/me/notifications?unread=1`                               | the signed-in person            |
| POST     | `/api/v1/me/notifications/:id/read`, `/me/notifications/read-all` | the signed-in person            |
| GET, PUT | `/api/v1/orgs/:orgId/notification-preferences`                    | any member (their own settings) |
