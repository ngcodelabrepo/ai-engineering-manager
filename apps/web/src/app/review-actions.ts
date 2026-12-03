"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { api, ApiError } from "../lib/api";
import { stepUpLoginUrl } from "../lib/step-up";

export interface ReviewActionState {
  error?: string;
  confirm?: string;
}

function fail(err: unknown, returnTo: string): ReviewActionState {
  if (err instanceof ApiError) {
    if (err.status === 403 && err.code === "mfa_required") redirect(stepUpLoginUrl(returnTo));
    if (err.status === 409 && err.code === "confirm_cost") return { confirm: err.message };
    if (err.status === 403 && err.code !== "waiver_required")
      return { error: "You don't have permission to do that." };
    return { error: err.message };
  }
  throw err;
}

export async function requestReview(
  orgId: string,
  runId: string,
  _: ReviewActionState,
  form: FormData,
): Promise<ReviewActionState> {
  const path = `/orgs/${orgId}/ticket-runs/${runId}`;
  try {
    await api(`/orgs/${orgId}/ticket-runs/${runId}/reviews`, {
      method: "POST",
      body: form.get("confirm") === "yes" ? { confirm: true } : {},
    });
  } catch (err) {
    return fail(err, path);
  }
  revalidatePath(path);
  return {};
}

export async function closeComment(
  orgId: string,
  runId: string,
  commentId: string,
  how: "resolve" | "waive",
  _: ReviewActionState,
  form: FormData,
): Promise<ReviewActionState> {
  const path = `/orgs/${orgId}/ticket-runs/${runId}`;
  try {
    await api(`/orgs/${orgId}/review-comments/${commentId}/${how}`, {
      method: "POST",
      body: { note: String(form.get("note") ?? "") },
    });
  } catch (err) {
    return fail(err, path);
  }
  revalidatePath(path);
  return {};
}
