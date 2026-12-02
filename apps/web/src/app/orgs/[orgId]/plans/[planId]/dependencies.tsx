"use client";

import { useActionState } from "react";
import { changeDependency, type ActionState } from "../../../../architecture-actions";

/** Add or remove "depends on" links for one ticket. Cycles come back as an error. */
export function DependencyEditor({
  orgId,
  planId,
  ticketKey,
  dependsOn,
  candidates,
}: {
  orgId: string;
  planId: string;
  ticketKey: string;
  dependsOn: string[];
  candidates: string[];
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(
    changeDependency.bind(null, orgId, planId, ticketKey),
    {},
  );
  const options = candidates.filter((k) => k !== ticketKey && !dependsOn.includes(k));
  return (
    <form action={action} className="form" aria-label={`Dependencies of ${ticketKey}`}>
      {dependsOn.length > 0 && (
        <div className="row">
          {dependsOn.map((d) => (
            <button key={d} type="submit" name="remove" value={d} disabled={pending}>
              Remove {d}
            </button>
          ))}
        </div>
      )}
      {options.length > 0 && (
        <div className="row">
          <label>
            Depends on
            <select name="dependsOn" defaultValue="">
              <option value="" disabled>
                Choose a ticket
              </option>
              {options.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={pending}>
            Add dependency
          </button>
        </div>
      )}
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </form>
  );
}
