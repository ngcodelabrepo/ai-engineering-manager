"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { api, ApiError } from "../lib/api";
import { stepUpLoginUrl } from "../lib/step-up";

export interface RiskRulesState {
  error?: string;
  message?: string;
}

/** Saves a project's risk rules (JSON) or resets them. Approvers, with MFA. */
export async function saveRiskRules(
  orgId: string,
  projectId: string,
  _: RiskRulesState,
  form: FormData,
): Promise<RiskRulesState> {
  const path = `/orgs/${orgId}/projects/${projectId}/risk`;
  let body: Record<string, unknown>;
  if (form.get("how") === "reset") {
    body = { reset: true };
  } else {
    try {
      body = { rules: JSON.parse(String(form.get("rules") ?? "")) as unknown };
    } catch {
      return { error: "The rules are not valid JSON." };
    }
  }
  try {
    await api(`/orgs/${orgId}/projects/${projectId}/risk-rules`, { method: "PUT", body });
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 403 && err.code === "mfa_required") redirect(stepUpLoginUrl(path));
      if (err.status === 403) return { error: "Only owners and approvers change risk rules." };
      return { error: err.message };
    }
    throw err;
  }
  revalidatePath(path);
  return { message: body.reset ? "Back to the platform defaults." : "Saved." };
}
