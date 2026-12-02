"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { api, ApiError, type Org, type Project } from "../lib/api";

export interface FormState {
  error?: string;
}

function field(form: FormData, name: string): string {
  return String(form.get(name) ?? "").trim();
}

function message(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return "Your session expired. Sign in again.";
    if (err.status === 403) return "You don't have permission to do that.";
    return err.message;
  }
  throw err;
}

export async function createOrg(_: FormState, form: FormData): Promise<FormState> {
  const name = field(form, "name");
  const slug = field(form, "slug").toLowerCase();
  if (!name || !slug) return { error: "Name and slug are required." };
  let org: Org;
  try {
    org = await api<Org>("/orgs", { method: "POST", body: { name, slug } });
  } catch (err) {
    return { error: message(err) };
  }
  revalidatePath("/");
  redirect(`/orgs/${org.id}`);
}

export async function createProject(
  orgId: string,
  _: FormState,
  form: FormData,
): Promise<FormState> {
  const name = field(form, "name");
  const description = field(form, "description");
  if (!name) return { error: "Project name is required." };
  let project: Project;
  try {
    project = await api<Project>(`/orgs/${orgId}/projects`, {
      method: "POST",
      body: { name, description },
    });
  } catch (err) {
    return { error: message(err) };
  }
  revalidatePath(`/orgs/${orgId}`);
  redirect(`/orgs/${orgId}/projects/${project.id}`);
}

export interface AnalysisState {
  error?: string;
  /** Set when real API credits would be used: the message to show before confirming. */
  confirm?: string;
  started?: boolean;
}

export async function startAnalysis(
  orgId: string,
  projectId: string,
  _: AnalysisState,
  form: FormData,
): Promise<AnalysisState> {
  const confirm = form.get("confirm") === "yes";
  try {
    await api(`/orgs/${orgId}/projects/${projectId}/analysis`, {
      method: "POST",
      body: confirm ? { confirm: true } : {},
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && err.code === "confirm_cost") {
      return { confirm: err.message };
    }
    if (err instanceof ApiError && err.status === 409) {
      return { error: "An analysis is already running for this project." };
    }
    return { error: message(err) };
  }
  revalidatePath(`/orgs/${orgId}/projects/${projectId}`);
  return { started: true };
}
