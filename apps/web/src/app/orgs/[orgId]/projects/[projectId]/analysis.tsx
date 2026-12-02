"use client";

import { useActionState } from "react";
import { startAnalysis, type AnalysisState } from "../../../../actions";

export function AnalyseButton({ orgId, projectId }: { orgId: string; projectId: string }) {
  const [state, action, pending] = useActionState<AnalysisState, FormData>(
    startAnalysis.bind(null, orgId, projectId),
    {},
  );
  return (
    <form action={action} className="form">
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
          {pending ? "Starting…" : "Analyse requirements"}
        </button>
      )}
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
      {state.started && <p>Analysis started. Refresh in a moment to see the result.</p>}
    </form>
  );
}
