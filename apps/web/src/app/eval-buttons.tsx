"use client";

import { useActionState } from "react";
import { acknowledgeAlert, setUpSuite, startEval, type EvalActionState } from "./eval-actions";

function Result({ state }: { state: EvalActionState }) {
  return (
    <>
      {state.message && <p role="status">{state.message}</p>}
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </>
  );
}

export function SetUpSuiteButton(props: { orgId: string; suite: string; returnTo: string }) {
  const [state, action, pending] = useActionState<EvalActionState>(
    () => setUpSuite(props.orgId, props.suite, props.returnTo),
    {},
  );
  return (
    <form action={action}>
      <button type="submit" disabled={pending}>
        {pending ? "Creating…" : "Set up the suite's project"}
      </button>
      <Result state={state} />
    </form>
  );
}

export function StartEvalForm(props: {
  orgId: string;
  suite: string;
  returnTo: string;
  live: boolean;
  maxUsd: number;
  cases: number;
}) {
  const [state, action, pending] = useActionState<EvalActionState, FormData>(
    startEval.bind(null, props.orgId, props.suite, props.returnTo),
    {},
  );
  return (
    <form action={action} className="form" aria-label={`Run ${props.suite}`}>
      {props.live ? (
        <label>
          <input type="checkbox" name="confirm" required /> Use real API credits: {props.cases}{" "}
          tickets, at most US$
          {props.maxUsd.toFixed(2)} (within the monthly cap)
        </label>
      ) : (
        <p className="empty">
          Model calls are off: runs are scripted and free (checks the pipeline, not a model).
        </p>
      )}
      <button type="submit" disabled={pending}>
        {pending ? "Starting…" : "Run evaluation"}
      </button>
      <Result state={state} />
    </form>
  );
}

export function AcknowledgeButton(props: { orgId: string; scoreId: string; returnTo: string }) {
  const [state, action, pending] = useActionState<EvalActionState>(
    () => acknowledgeAlert(props.orgId, props.scoreId, props.returnTo),
    {},
  );
  return (
    <form action={action}>
      <button type="submit" disabled={pending}>
        Acknowledge
      </button>
      <Result state={state} />
    </form>
  );
}
