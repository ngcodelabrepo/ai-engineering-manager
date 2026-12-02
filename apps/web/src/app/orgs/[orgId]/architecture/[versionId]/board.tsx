"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import { approveArchitecture, decide, type ActionState } from "../../../../architecture-actions";
import type { Decision } from "../../../../../lib/api";

/** Reloads the page every few seconds while the architecture team is still working. */
export function RefreshWhileGenerating() {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(id);
  }, [router]);
  return null;
}

export function DecisionActions({
  orgId,
  versionId,
  decision,
}: {
  orgId: string;
  versionId: string;
  decision: Decision;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(
    decide.bind(null, orgId, versionId, decision.id),
    {},
  );
  const [rejecting, setRejecting] = useState(false);
  const fixed = decision.source === "user";
  return (
    <form action={action} className="form" aria-label={`Decide ${decision.category}`}>
      {!fixed && decision.options.length > 1 && (
        <label>
          Option
          <select name="selected" defaultValue={decision.selected ?? decision.recommended}>
            {decision.options.map((o) => (
              <option key={o.id} value={o.technology}>
                {o.technology}
                {o.technology === decision.recommended ? " (recommended)" : ""}
              </option>
            ))}
          </select>
        </label>
      )}
      {rejecting && (
        <label>
          Why reject?
          <textarea name="note" required rows={2} />
        </label>
      )}
      <div className="row">
        {rejecting ? (
          <>
            <button type="submit" name="action" value="reject" disabled={pending}>
              {pending ? "Saving…" : "Confirm rejection"}
            </button>
            <button type="button" onClick={() => setRejecting(false)}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button type="submit" name="action" value="approve" disabled={pending}>
              {pending ? "Saving…" : "Approve"}
            </button>
            {!fixed && (
              <button type="button" onClick={() => setRejecting(true)}>
                Reject
              </button>
            )}
          </>
        )}
      </div>
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </form>
  );
}

export function ApproveArchitectureButton({
  orgId,
  versionId,
  ready,
}: {
  orgId: string;
  versionId: string;
  ready: boolean;
}) {
  const [state, action, pending] = useActionState<ActionState>(
    approveArchitecture.bind(null, orgId, versionId),
    {},
  );
  return (
    <form action={action} className="form">
      {!ready && <p className="empty">Approve every decision to enable this.</p>}
      <button type="submit" disabled={!ready || pending}>
        {pending ? "Approving…" : "Approve architecture"}
      </button>
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </form>
  );
}
