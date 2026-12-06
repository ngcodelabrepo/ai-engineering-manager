"use client";

import { useActionState } from "react";
import { saveRiskRules, type RiskRulesState } from "../../../../../risk-actions";

export function RiskRulesForm(props: {
  orgId: string;
  projectId: string;
  json: string;
  custom: boolean;
}) {
  const [state, action, pending] = useActionState<RiskRulesState, FormData>(
    saveRiskRules.bind(null, props.orgId, props.projectId),
    {},
  );
  return (
    <form action={action} className="form" aria-label="Risk rules">
      <label>
        Rules (JSON)
        <textarea
          name="rules"
          defaultValue={props.json}
          rows={24}
          spellCheck={false}
          className="code"
        />
      </label>
      <div className="row">
        <button type="submit" name="how" value="save" disabled={pending}>
          {pending ? "Saving…" : "Save rules"}
        </button>
        {props.custom && (
          <button type="submit" name="how" value="reset" disabled={pending}>
            Reset to the platform defaults
          </button>
        )}
      </div>
      {state.message && <p role="status">{state.message}</p>}
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </form>
  );
}
