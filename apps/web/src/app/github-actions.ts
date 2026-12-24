"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { api, ApiError } from "../lib/api";
import { stepUpLoginUrl } from "../lib/step-up";

export interface GitHubActionState {
  error?: string;
  saved?: boolean;
}

function fail(err: unknown, returnTo: string): GitHubActionState {
  if (err instanceof ApiError) {
    if (err.status === 403 && err.code === "mfa_required") redirect(stepUpLoginUrl(returnTo));
    if (err.status === 403) return { error: "You don't have permission to do that." };
    return { error: err.message };
  }
  throw err;
}

/** Sends the owner to GitHub to install the App; GitHub returns to /github/setup. */
export async function connectGitHub(orgId: string): Promise<GitHubActionState> {
  let url: string;
  try {
    url = (await api<{ url: string }>(`/orgs/${orgId}/github/install`, { method: "POST" })).url;
  } catch (err) {
    return fail(err, `/orgs/${orgId}`);
  }
  redirect(url);
}

export async function linkRepository(
  orgId: string,
  projectId: string,
  installationId: string,
  repositoryId: number,
): Promise<GitHubActionState> {
  const path = `/orgs/${orgId}/projects/${projectId}/repository`;
  try {
    await api(`/orgs/${orgId}/projects/${projectId}/repository`, {
      method: "PUT",
      body: { installationId, repositoryId },
    });
  } catch (err) {
    return fail(err, path);
  }
  revalidatePath(path);
  redirect(`/orgs/${orgId}/projects/${projectId}`);
}

export async function unlinkRepository(
  orgId: string,
  projectId: string,
): Promise<GitHubActionState> {
  const path = `/orgs/${orgId}/projects/${projectId}/repository`;
  try {
    await api(`/orgs/${orgId}/projects/${projectId}/repository`, { method: "DELETE" });
  } catch (err) {
    return fail(err, path);
  }
  revalidatePath(path);
  return {};
}

/** MC-1: an admin overrides the detected language; null goes back to detection. */
export async function setRepositoryLanguage(
  orgId: string,
  projectId: string,
  _prev: GitHubActionState,
  form: FormData,
): Promise<GitHubActionState> {
  const path = `/orgs/${orgId}/projects/${projectId}/repository`;
  const value = String(form.get("language") ?? "");
  try {
    await api(`${path}/language`, {
      method: "PUT",
      body: { language: value === "detect" ? null : value },
    });
  } catch (err) {
    return fail(err, path);
  }
  revalidatePath(path);
  revalidatePath(`/orgs/${orgId}/projects/${projectId}`);
  return { saved: true };
}

/** MD-3: opens the pull request adding the Flutter CI workflow (admins, with MFA). */
export async function proposeCiWorkflow(
  orgId: string,
  projectId: string,
  _prev: GitHubActionState,
  form: FormData,
): Promise<GitHubActionState & { url?: string }> {
  const path = `/orgs/${orgId}/projects/${projectId}/repository`;
  let url: string;
  try {
    url = (
      await api<{ url: string }>(`${path}/ci-workflow`, {
        method: "POST",
        body: {
          ios: form.get("ios") === "on",
          alongsideExisting: form.get("alongsideExisting") === "on",
        },
      })
    ).url;
  } catch (err) {
    return fail(err, path);
  }
  revalidatePath(path);
  return { saved: true, url };
}
