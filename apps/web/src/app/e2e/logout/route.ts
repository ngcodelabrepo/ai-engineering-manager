import { NextResponse } from "next/server";
import { E2E_COOKIE, e2eEnabled } from "../../../lib/e2e-auth";

export async function GET(request: Request) {
  if (!e2eEnabled()) return new NextResponse(null, { status: 404 });
  const res = NextResponse.redirect(new URL("/", request.url));
  res.cookies.delete(E2E_COOKIE);
  return res;
}
