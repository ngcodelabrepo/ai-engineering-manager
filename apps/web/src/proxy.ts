import { NextResponse } from "next/server";
import { auth0 } from "./lib/auth0";

/**
 * Network boundary (Next.js 16 proxy). Auth0's middleware serves /auth/login, /auth/callback
 * and /auth/logout and keeps the session cookie rolling on every other request.
 * In end-to-end test mode the Auth0 session is not used at all.
 */
export async function proxy(request: Request) {
  if (process.env.AIEM_E2E === "1" && process.env.E2E_SIGNING_JWK) return NextResponse.next();
  return auth0.middleware(request);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)"],
};
