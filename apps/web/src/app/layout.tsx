import Link from "next/link";
import type { ReactNode } from "react";
import { api } from "../lib/api";
import { getViewer, LOGOUT_PATH } from "../lib/session";
import "./globals.css";

export const metadata = {
  title: "AI Engineering Manager",
  description: "Autonomous AI software development organisation",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const viewer = await getViewer();
  // Unread count for the header; the header never fails the page.
  const unread = viewer
    ? await api<{ unread: number }>("/me/notifications?unread=1")
        .then((r) => r.unread)
        .catch(() => 0)
    : 0;
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <Link href="/" className="brand">
            AI Engineering Manager
          </Link>
          {viewer ? (
            <nav>
              <Link href="/notifications" data-testid="inbox-link">
                Notifications
                {unread > 0 && (
                  <span className="tag" data-testid="unread">
                    {unread}
                  </span>
                )}
              </Link>
              <span className="who">{viewer.email || viewer.name}</span>
              {/* Plain <a>: logout is a server route, not a client navigation. */}
              <a href={LOGOUT_PATH()}>Log out</a>
            </nav>
          ) : null}
        </header>
        <main className="page">{children}</main>
      </body>
    </html>
  );
}
