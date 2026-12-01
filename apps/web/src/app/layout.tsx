import Link from "next/link";
import type { ReactNode } from "react";
import { getViewer, LOGOUT_PATH } from "../lib/session";
import "./globals.css";

export const metadata = {
  title: "AI Engineering Manager",
  description: "Autonomous AI software development organisation",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const viewer = await getViewer();
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <Link href="/" className="brand">
            AI Engineering Manager
          </Link>
          {viewer ? (
            <nav>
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
