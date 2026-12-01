import { createHash } from "node:crypto";

/** Hash of the (non-existent) row before the first event. */
export const GENESIS_HASH = "0".repeat(64);

export interface HashedFields {
  occurredAt: string;
  orgId: string | null;
  actorType: string;
  actorId: string;
  action: string;
  subjectType: string;
  subjectId: string;
  payload: unknown;
}

/** JSON with object keys sorted at every level, so jsonb's key reordering doesn't matter. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/** sha256(prevHash + canonical event). Changing any field or any earlier row breaks the chain. */
export function eventHash(prevHash: string, fields: HashedFields): string {
  return createHash("sha256")
    .update(prevHash)
    .update("\n")
    .update(canonicalJson(fields))
    .digest("hex");
}
