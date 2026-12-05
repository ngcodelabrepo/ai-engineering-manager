"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { api, ApiError } from "../lib/api";
import { stepUpLoginUrl } from "../lib/step-up";

export interface EvalActionState {
  error?: string;
  message?: string;
}

async function call(path: string, body: unknown, returnTo: string, forbidden: string) {
  try {
    return { ok: await api<Record<string, unknown>>(path, { method: "POST", body }) };
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 403 && err.code === "mfa_required") redirect(stepUpLoginUrl(returnTo));
      if (err.status === 403) return { error: forbidden };
      return { error: err.message };
    }
    throw err;
  }
}

/** Creates the project a suite runs in (never one of the organisation's real projects). */
export async function setUpSuite(
  orgId: string,
  suite: string,
  returnTo: string,
): Promise<EvalActionState> {
  const r = await call(
    `/orgs/${orgId}/eval-suites/${suite}/project`,
    {},
    returnTo,
    "Only owners and admins set up suites.",
  );
  if ("error" in r) return { error: r.error };
  revalidatePath(returnTo);
  return { message: "Project created. Link the sample repository to it." };
}

/** Starts a suite by hand. With real model calls the form must confirm the cost. */
export async function startEval(
  orgId: string,
  suite: string,
  returnTo: string,
  _: EvalActionState,
  form: FormData,
): Promise<EvalActionState> {
  const r = await call(
    `/orgs/${orgId}/evals`,
    { suite, confirm: form.get("confirm") === "on" },
    returnTo,
    "Only the owner starts evaluations (they can spend credits).",
  );
  if ("error" in r) return { error: r.error };
  revalidatePath(returnTo);
  return { message: "Evaluation started. Cases run one after another; refresh to follow." };
}

export async function acknowledgeAlert(
  orgId: string,
  scoreId: string,
  returnTo: string,
): Promise<EvalActionState> {
  const r = await call(
    `/orgs/${orgId}/eval-scores/${scoreId}/acknowledge`,
    {},
    returnTo,
    "Only the owner acknowledges alerts.",
  );
  if ("error" in r) return { error: r.error };
  revalidatePath(returnTo);
  return { message: "Acknowledged." };
}
