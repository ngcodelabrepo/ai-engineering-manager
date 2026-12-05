"use server";

import { api, ApiError } from "../lib/api";

export interface RunLog {
  id: string;
  status: string;
  active: boolean;
  log: string;
}

/** The run's log as last written by the platform (about once a second while it works). */
export async function readRunLog(
  orgId: string,
  runId: string,
): Promise<RunLog | { error: string }> {
  try {
    return await api<RunLog>(`/orgs/${orgId}/ticket-runs/${runId}/log`);
  } catch (err) {
    if (err instanceof ApiError) return { error: err.message };
    throw err;
  }
}
