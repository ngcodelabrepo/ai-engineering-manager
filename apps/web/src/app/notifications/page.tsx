import {
  api,
  handlePageError,
  type Me,
  type NotificationItem,
  type NotificationPreferences,
} from "../../lib/api";
import { markAllRead, openNotification, savePreference } from "../notification-actions";

export const dynamic = "force-dynamic";

/** MB-1: the signed-in person's inbox and their email settings per organisation. */
export default async function NotificationsPage() {
  let inbox: { unread: number; items: NotificationItem[] }, me: Me;
  let prefs: { orgId: string; name: string; p: NotificationPreferences }[];
  try {
    [inbox, me] = await Promise.all([
      api<{ unread: number; items: NotificationItem[] }>("/me/notifications"),
      api<Me>("/me"),
    ]);
    prefs = await Promise.all(
      me.organizations.map(async (o) => ({
        orgId: o.id,
        name: o.name,
        p: await api<NotificationPreferences>(`/orgs/${o.id}/notification-preferences`),
      })),
    );
  } catch (err) {
    handlePageError(err, "/notifications");
  }

  return (
    <>
      <h1>Notifications</h1>
      <section className="card" aria-label="Inbox">
        <h2>
          Inbox <span className="tag">{inbox.unread} unread</span>
        </h2>
        {inbox.unread > 0 && (
          <form action={markAllRead}>
            <button type="submit">Mark all read</button>
          </form>
        )}
        {inbox.items.length === 0 ? (
          <p className="empty">
            Nothing yet. You will hear about approvals, escalations and alerts here.
          </p>
        ) : (
          <ul className="list">
            {inbox.items.map((n) => (
              <li key={n.id} className={n.readAt ? "read" : "unread"} data-testid="notification">
                <form action={openNotification.bind(null, n.id, n.link)}>
                  <button type="submit" className="link">
                    {!n.readAt && <strong>● </strong>}
                    {n.title}
                  </button>
                  <p className="empty">
                    {n.body} · {n.orgName} · {new Date(n.createdAt).toLocaleString()}
                  </p>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      {prefs.map(({ orgId, name, p }) => (
        <section key={orgId} className="card" aria-label={`Settings for ${name}`}>
          <h2>Settings: {name}</h2>
          {!p.emailConfigured && (
            <p className="empty">
              Email is not set up on this server (SMTP_URL); only the inbox is used.
            </p>
          )}
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Inbox</th>
                <th>Email</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {p.kinds.map((k) => (
                <tr key={k.kind}>
                  <td>{k.label}</td>
                  <td colSpan={3}>
                    <form action={savePreference.bind(null, orgId, k.kind)} className="row">
                      <label>
                        <input
                          type="checkbox"
                          name="inApp"
                          defaultChecked={k.inApp}
                          aria-label={`${k.label}: inbox`}
                        />
                        inbox
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          name="email"
                          defaultChecked={k.email}
                          aria-label={`${k.label}: email`}
                        />
                        email
                      </label>
                      <button type="submit">Save</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="empty">You only hear about events your role in {name} can act on.</p>
        </section>
      ))}
    </>
  );
}
