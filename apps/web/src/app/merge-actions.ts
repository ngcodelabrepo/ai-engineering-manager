"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { api, ApiError } from "../lib/api";
import { stepUpLoginUrl } from "../lib/step-up";

export interface MergeActionState {
  error?: string;
  message?: string;
}

/** Approve (and merge), reject, or retry a refused merge. Approvers only, with MFA. */
export async function decideMerge(
  orgId: string,
  requestId: string,
  returnTo: string,
  _: MergeActionState,
  form: FormData,
): Promise<MergeActionState> {
  const how = String(form.get("how"));
  if (!["approve", "reject", "retry"].includes(how)) return { error: "Unknown action." };
  let result: { status: string; error: string | null };
  try {
    result = await api(`/orgs/${orgId}/merge-requests/${requestId}/${how}`, {
      method: "POST",
      body: { note: String(form.get("note") ?? "") },
    });
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 403 && err.code === "mfa_required") redirect(stepUpLoginUrl(returnTo));
      if (err.status === 403) return { error: "Only approvers can decide merges." };
      return { error: err.message };
    }
    throw err;
  }
  revalidatePath(returnTo);
  if (result.status === "merged") return { message: "Merged." };
  if (result.error) return { error: result.error };
  return { message: `Request ${result.status}.` };
}
