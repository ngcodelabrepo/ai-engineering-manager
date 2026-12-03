"use client";

import { useActionState } from "react";
import { startTicketRun, type ActionState } from "../../../../architecture-actions";

/** Starts an agent on a ready ticket; asks first when real API credits would be used. */
export function RunTicketButton(props: {
  orgId: string;
  planId: string;
  ticketId: string;
  ticketKey: string;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(
    startTicketRun.bind(null, props.orgId, props.planId, props.ticketId),
    {},
  );
  return (
    <form action={action} className="form" aria-label={`Run agent on ${props.ticketKey}`}>
      {state.confirm ? (
        <>
          <p role="alert">{state.confirm}</p>
          <input type="hidden" name="confirm" value="yes" />
          <button type="submit" disabled={pending}>
            {pending ? "Starting…" : "Confirm and run"}
          </button>
        </>
      ) : (
        <button type="submit" disabled={pending}>
          {pending ? "Starting…" : "Run agent"}
        </button>
      )}
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </form>
  );
}
