import { NextResponse } from "next/server";
import { E2E_COOKIE, e2eEnabled } from "../../../lib/e2e-auth";

export async function GET() {
  if (!e2eEnabled()) return new NextResponse(null, { status: 404 });
  const res = new NextResponse(null, { status: 303, headers: { location: "/" } });
  res.cookies.delete(E2E_COOKIE);
  return res;
}
