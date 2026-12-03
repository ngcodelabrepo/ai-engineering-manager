"use client";

import { useActionState } from "react";
import { unblockTicket, type ActionState } from "../../../../architecture-actions";

/** A person takes over a ticket the fix loop escalated. */
export function UnblockButton(props: {
  orgId: string;
  ticketId: string;
  ticketKey: string;
  returnTo: string;
}) {
  const [state, action, pending] = useActionState<ActionState>(
    unblockTicket.bind(null, props.orgId, props.ticketId, props.returnTo),
    {},
  );
  return (
    <form action={action} className="form" aria-label={`Unblock ${props.ticketKey}`}>
      <button type="submit" disabled={pending}>
        {pending ? "Unblocking…" : "Unblock"}
      </button>
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </form>
  );
}
