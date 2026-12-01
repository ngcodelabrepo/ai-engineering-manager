import "server-only";
import { decodeJwt } from "jose";
import { cookies } from "next/headers";
import { auth0 } from "./auth0";
import { E2E_COOKIE, e2eEnabled } from "./e2e-auth";

export interface Viewer {
  name: string;
  email: string;
}

const NS = "https://aiem.ngcodelab.com/";

/** The signed-in person, or null. */
export async function getViewer(): Promise<Viewer | null> {
  if (e2eEnabled()) {
    const token = (await cookies()).get(E2E_COOKIE)?.value;
    if (!token) return null;
    const claims = decodeJwt(token);
    return { name: String(claims[`${NS}name`] ?? ""), email: String(claims[`${NS}email`] ?? "") };
  }
  const session = await auth0.getSession();
  if (!session) return null;
  return { name: session.user.name ?? "", email: session.user.email ?? "" };
}

/** Access token for the platform API, or null when nobody is signed in. */
export async function getApiToken(): Promise<string | null> {
  if (e2eEnabled()) return (await cookies()).get(E2E_COOKIE)?.value ?? null;
  const session = await auth0.getSession();
  if (!session) return null;
  const { token } = await auth0.getAccessToken();
  return token;
}

export const LOGOUT_PATH = () => (e2eEnabled() ? "/e2e/logout" : "/auth/logout");
