import { NextResponse } from "next/server";
import { api, ApiError } from "../../../../../../lib/api";

/** MD-2: a build download. The API checks access and returns a 15-minute link; we redirect to it. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ orgId: string; artifactId: string }> },
) {
  const { orgId, artifactId } = await params;
  try {
    const { url } = await api<{ url: string }>(`/orgs/${orgId}/builds/${artifactId}/download`);
    return NextResponse.redirect(url);
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 500;
    const message =
      status === 410
        ? "This build has expired."
        : status === 404
          ? "No such build."
          : "Download failed.";
    return new NextResponse(message, {
      status: status === 401 || status === 403 ? status : status,
    });
  }
}
