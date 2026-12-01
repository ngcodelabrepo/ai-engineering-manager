import { NextResponse } from "next/server";
import { E2E_COOKIE, e2eEnabled, mintE2eToken } from "../../../lib/e2e-auth";

/** Test-only sign-in (see lib/e2e-auth.ts). 404 unless end-to-end mode is configured. */
export async function GET(request: Request) {
  if (!e2eEnabled()) return new NextResponse(null, { status: 404 });
  const url = new URL(request.url);
  const subject = url.searchParams.get("sub") ?? "e2e|user";
  const email = url.searchParams.get("email") ?? "e2e@example.com";
  const token = await mintE2eToken({
    subject,
    email,
    name: url.searchParams.get("name") ?? email,
    mfa: url.searchParams.get("mfa") === "1",
  });
  // Relative Location keeps the browser on the host it used (the cookie is host-scoped).
  const res = new NextResponse(null, { status: 303, headers: { location: "/" } });
  res.cookies.set(E2E_COOKIE, token, { httpOnly: true, sameSite: "lax", path: "/" });
  return res;
}
