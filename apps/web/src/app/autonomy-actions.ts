"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { api, ApiError } from "../lib/api";
import { stepUpLoginUrl } from "../lib/step-up";

export interface AutonomyState {
  error?: string;
  message?: string;
}

async function send(
  path: string,
  method: "PUT" | "POST",
  body: unknown,
  returnTo: string,
  forbidden: string,
) {
  try {
    return { ok: await api<Record<string, unknown>>(path, { method, body }) };
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 403 && err.code === "mfa_required") redirect(stepUpLoginUrl(returnTo));
      if (err.status === 403) return { error: forbidden };
      return { error: err.message };
    }
    throw err;
  }
}

/** On/off and limits: the owner, with MFA. */
export async function configureAutonomy(
  orgId: string,
  projectId: string,
  _: AutonomyState,
  form: FormData,
): Promise<AutonomyState> {
  const path = `/orgs/${orgId}/projects/${projectId}/autonomy`;
  const r = await send(
    path,
    "PUT",
    {
      enabled: form.get("enabled") === "on",
      dailyLimit: Number(form.get("dailyLimit")),
      minEvalScore: Number(form.get("minEvalScore")) / 100,
      evalMaxAgeDays: Number(form.get("evalMaxAgeDays")),
    },
    path,
    "Only the owner changes autonomous mode.",
  );
  if ("error" in r) return { error: r.error };
  revalidatePath(path);
  return { message: r.ok.enabled ? "Autonomous mode is on." : "Autonomous mode is off." };
}

/** The kill switch for one project, or resuming it (the owner, with MFA). */
export async function pauseOrResume(
  orgId: string,
  projectId: string,
  _: AutonomyState,
  form: FormData,
): Promise<AutonomyState> {
  const path = `/orgs/${orgId}/projects/${projectId}/autonomy`;
  const resume = form.get("how") === "resume";
  const r = await send(
    `${path}/${resume ? "resume" : "pause"}`,
    "POST",
    { reason: String(form.get("reason") ?? "") },
    path,
    resume ? "Only the owner resumes autonomous mode." : "You cannot pause autonomous mode.",
  );
  if ("error" in r) return { error: r.error };
  revalidatePath(path);
  return {
    message: resume ? "Resumed." : "Paused: nothing merges on its own until the owner resumes.",
  };
}

/** The kill switch for every project of the organisation. */
export async function pauseAll(
  orgId: string,
  _: AutonomyState,
  form: FormData,
): Promise<AutonomyState> {
  const path = `/orgs/${orgId}`;
  const r = await send(
    `/orgs/${orgId}/autonomy/pause-all`,
    "POST",
    { reason: String(form.get("reason") ?? "") },
    path,
    "You cannot pause autonomous mode.",
  );
  if ("error" in r) return { error: r.error };
  revalidatePath(path);
  const n = Number(r.ok.paused ?? 0);
  return {
    message: n
      ? `Paused autonomous mode on ${n} project(s).`
      : "No project was merging on its own.",
  };
}
