"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { api, ApiError } from "../lib/api";
import { stepUpLoginUrl } from "../lib/step-up";

export interface ActionState {
  error?: string;
  /** Set when real API credits would be used: the message to show before confirming. */
  confirm?: string;
  done?: boolean;
}

function fail(err: unknown, returnTo: string): ActionState {
  if (err instanceof ApiError) {
    // Approving decisions needs a recent multi-factor login: send the user through step-up.
    if (err.status === 403 && err.code === "mfa_required") redirect(stepUpLoginUrl(returnTo));
    if (err.status === 401) return { error: "Your session expired. Sign in again." };
    if (err.status === 403) return { error: "You don't have permission to do that." };
    return { error: err.message };
  }
  throw err;
}

export async function addRequirement(
  orgId: string,
  projectId: string,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const path = `/orgs/${orgId}/projects/${projectId}`;
  const body = String(form.get("body") ?? "").trim();
  const kind = String(form.get("kind") ?? "functional");
  if (!body) return { error: "Describe the requirement." };
  try {
    await api(`${path}/requirements`, { method: "POST", body: { kind, body } });
  } catch (err) {
    return fail(err, path);
  }
  revalidatePath(path);
  return { done: true };
}

export async function startArchitecture(
  orgId: string,
  projectId: string,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const path = `/orgs/${orgId}/projects/${projectId}`;
  const confirm = form.get("confirm") === "yes";
  let id: string;
  try {
    id = (
      await api<{ id: string }>(`${path}/architecture`, {
        method: "POST",
        body: confirm ? { confirm: true } : {},
      })
    ).id;
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && err.code === "confirm_cost") {
      return { confirm: err.message };
    }
    if (err instanceof ApiError && err.status === 409 && err.code === "already_running") {
      return { error: "An architecture discussion is already running for this project." };
    }
    return fail(err, path);
  }
  revalidatePath(path);
  redirect(`/orgs/${orgId}/architecture/${id}`);
}

export async function decide(
  orgId: string,
  versionId: string,
  decisionId: string,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const path = `/orgs/${orgId}/architecture/${versionId}`;
  const action = form.get("action") === "reject" ? "reject" : "approve";
  const url = `/orgs/${orgId}/architecture-versions/${versionId}/decisions/${decisionId}/${action}`;
  try {
    if (action === "reject") {
      const note = String(form.get("note") ?? "").trim();
      if (!note) return { error: "Say why you are rejecting this decision." };
      await api(url, { method: "POST", body: { note } });
    } else {
      const selected = String(form.get("selected") ?? "").trim();
      await api(url, { method: "POST", body: selected ? { selected } : {} });
    }
  } catch (err) {
    return fail(err, path);
  }
  revalidatePath(path);
  return { done: true };
}

export async function approveArchitecture(
  orgId: string,
  versionId: string,
  _: ActionState,
): Promise<ActionState> {
  const path = `/orgs/${orgId}/architecture/${versionId}`;
  try {
    await api(`/orgs/${orgId}/architecture-versions/${versionId}/approve`, { method: "POST" });
  } catch (err) {
    return fail(err, path);
  }
  revalidatePath(path);
  return { done: true };
}

export async function startPlanning(
  orgId: string,
  projectId: string,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const path = `/orgs/${orgId}/projects/${projectId}`;
  const confirm = form.get("confirm") === "yes";
  let id: string;
  try {
    id = (
      await api<{ id: string }>(`${path}/plan`, {
        method: "POST",
        body: confirm ? { confirm: true } : {},
      })
    ).id;
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && err.code === "confirm_cost") {
      return { confirm: err.message };
    }
    if (err instanceof ApiError && err.status === 409 && err.code === "already_running") {
      return { error: "Planning is already running for this project." };
    }
    return fail(err, path);
  }
  revalidatePath(path);
  redirect(`/orgs/${orgId}/plans/${id}`);
}

export async function changeDependency(
  orgId: string,
  planId: string,
  ticketKey: string,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const path = `/orgs/${orgId}/plans/${planId}`;
  const url = `/orgs/${orgId}/plans/${planId}/tickets/${encodeURIComponent(ticketKey)}/dependencies`;
  const remove = String(form.get("remove") ?? "");
  const add = String(form.get("dependsOn") ?? "");
  try {
    if (remove) await api(`${url}/${encodeURIComponent(remove)}`, { method: "DELETE" });
    else if (add) await api(url, { method: "POST", body: { dependsOn: add } });
    else return { error: "Choose a ticket." };
  } catch (err) {
    return fail(err, path);
  }
  revalidatePath(path);
  return { done: true };
}

export async function startTicketRun(
  orgId: string,
  planId: string,
  ticketId: string,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const path = `/orgs/${orgId}/plans/${planId}`;
  const confirm = form.get("confirm") === "yes";
  let id: string;
  try {
    id = (
      await api<{ id: string }>(`/orgs/${orgId}/tickets/${ticketId}/runs`, {
        method: "POST",
        body: confirm ? { confirm: true } : {},
      })
    ).id;
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && err.code === "confirm_cost") {
      return { confirm: err.message };
    }
    if (err instanceof ApiError && (err.status === 409 || err.status === 503)) {
      return { error: err.message };
    }
    return fail(err, path);
  }
  revalidatePath(path);
  redirect(`/orgs/${orgId}/ticket-runs/${id}`);
}

export async function unblockTicket(
  orgId: string,
  ticketId: string,
  returnTo: string,
): Promise<ActionState> {
  try {
    await api(`/orgs/${orgId}/tickets/${ticketId}/unblock`, { method: "POST" });
  } catch (err) {
    return fail(err, returnTo);
  }
  revalidatePath(returnTo);
  return { done: true };
}
