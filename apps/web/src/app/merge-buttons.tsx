"use client";

import { useActionState } from "react";
import { decideMerge, type MergeActionState } from "./merge-actions";

/** Decision form for one approval request. */
export function MergeDecision(props: {
  orgId: string;
  requestId: string;
  status: string;
  returnTo: string;
}) {
  const [state, action, pending] = useActionState<MergeActionState, FormData>(
    decideMerge.bind(null, props.orgId, props.requestId, props.returnTo),
    {},
  );
  return (
    <form action={action} className="form" aria-label="Merge decision">
      {props.status === "pending" && (
        <>
          <label>
            Note (required to reject)
            <input name="note" maxLength={2000} />
          </label>
          <div className="row">
            <button type="submit" name="how" value="approve" disabled={pending}>
              {pending ? "Working…" : "Approve and merge"}
            </button>
            <button type="submit" name="how" value="reject" disabled={pending}>
              Reject
            </button>
          </div>
        </>
      )}
      {props.status === "refused" && (
        <button type="submit" name="how" value="retry" disabled={pending}>
          {pending ? "Working…" : "Try the merge again"}
        </button>
      )}
      {state.message && <p role="status">{state.message}</p>}
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </form>
  );
}
