"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { api, ApiError } from "../lib/api";

/** Marks one notification read, then opens what it points to. */
export async function openNotification(id: string, link: string) {
  await api(`/me/notifications/${id}/read`, { method: "POST", body: {} }).catch(() => undefined);
  revalidatePath("/", "layout");
  redirect(link);
}

export async function markAllRead() {
  await api("/me/notifications/read-all", { method: "POST", body: {} });
  revalidatePath("/", "layout");
}

export async function savePreference(orgId: string, kind: string, form: FormData) {
  try {
    await api(`/orgs/${orgId}/notification-preferences`, {
      method: "PUT",
      body: { kind, inApp: form.get("inApp") === "on", email: form.get("email") === "on" },
    });
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
  }
  revalidatePath("/notifications");
}
