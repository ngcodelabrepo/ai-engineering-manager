import Link from "next/link";
import { redirect } from "next/navigation";
import { api, ApiError, type Org } from "../../../lib/api";
import { loginUrl, stepUpLoginUrl } from "../../../lib/step-up";

export const dynamic = "force-dynamic";

/** Organisation named in the install state. Only read here; the API verifies the signature. */
function orgFromState(state: string): string | null {
  try {
    const payload = JSON.parse(
      Buffer.from(state.split(".")[1] ?? "", "base64url").toString("utf8"),
    );
    return typeof payload.org === "string" ? payload.org : null;
  } catch {
    return null;
  }
}

/** GitHub App "Setup URL": GitHub sends the owner back here after installing the App. */
export default async function GitHubSetupPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const q = await searchParams;
  const here = `/github/setup?${new URLSearchParams(
    Object.entries(q).filter((e): e is [string, string] => typeof e[1] === "string"),
  ).toString()}`;
  const state = q.state ?? "";
  const installationId = Number(q.installation_id);
  const orgId = orgFromState(state);
  let error = "";
  if (!orgId || !Number.isSafeInteger(installationId)) {
    error =
      "GitHub did not send back a valid installation. Start again from your organisation page.";
  } else {
    try {
      await api<Org>(`/orgs/${orgId}/github/installations`, {
        method: "POST",
        body: { installationId, state },
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) redirect(loginUrl(here));
      if (err instanceof ApiError && err.code === "mfa_required") redirect(stepUpLoginUrl(here));
      error = err instanceof ApiError ? err.message : "Connecting GitHub failed.";
    }
    if (!error) redirect(`/orgs/${orgId}?github=connected`);
  }
  return (
    <section className="card">
      <h1>Connecting GitHub</h1>
      <p role="alert" className="error">
        {error}
      </p>
      <p>
        <Link href={orgId ? `/orgs/${orgId}` : "/"}>Back</Link>
      </p>
    </section>
  );
}
