"use client";

import { useActionState } from "react";
import { configureAutonomy, pauseAll, pauseOrResume, type AutonomyState } from "./autonomy-actions";

function Result({ state }: { state: AutonomyState }) {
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

export function AutonomySettingsForm(props: {
  orgId: string;
  projectId: string;
  enabled: boolean;
  dailyLimit: number;
  minEvalScore: number;
  evalMaxAgeDays: number;
}) {
  const [state, action, pending] = useActionState<AutonomyState, FormData>(
    configureAutonomy.bind(null, props.orgId, props.projectId),
    {},
  );
  return (
    <form action={action} className="form" aria-label="Autonomy settings">
      <label>
        <input type="checkbox" name="enabled" defaultChecked={props.enabled} /> Merge low-risk
        changes on their own
      </label>
      <label>
        Automatic merges per 24 hours (1-50)
        <input name="dailyLimit" type="number" min={1} max={50} defaultValue={props.dailyLimit} />
      </label>
      <label>
        Minimum evaluation score of the implementer&apos;s role and model (%)
        <input
          name="minEvalScore"
          type="number"
          min={50}
          max={100}
          defaultValue={Math.round(props.minEvalScore * 100)}
        />
      </label>
      <label>
        Evaluation no older than (days)
        <input
          name="evalMaxAgeDays"
          type="number"
          min={1}
          max={90}
          defaultValue={props.evalMaxAgeDays}
        />
      </label>
      <button type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </button>
      <Result state={state} />
    </form>
  );
}

export function KillSwitch(props: {
  orgId: string;
  projectId: string;
  paused: boolean;
  canResume: boolean;
}) {
  const [state, action, pending] = useActionState<AutonomyState, FormData>(
    pauseOrResume.bind(null, props.orgId, props.projectId),
    {},
  );
  return (
    <form action={action} className="form" aria-label="Kill switch">
      {props.paused ? (
        props.canResume && (
          <button type="submit" name="how" value="resume" disabled={pending}>
            Resume autonomous mode
          </button>
        )
      ) : (
        <>
          <label>
            Reason (optional)
            <input name="reason" maxLength={300} />
          </label>
          <button type="submit" name="how" value="pause" disabled={pending} className="danger">
            Pause: stop merging on its own
          </button>
        </>
      )}
      <Result state={state} />
    </form>
  );
}

export function PauseAllButton({ orgId }: { orgId: string }) {
  const [state, action, pending] = useActionState<AutonomyState, FormData>(
    pauseAll.bind(null, orgId),
    {},
  );
  return (
    <form action={action} className="row" aria-label="Pause all autonomous merges">
      <input name="reason" placeholder="Reason (optional)" maxLength={300} />
      <button type="submit" disabled={pending} className="danger">
        Pause all autonomous merges
      </button>
      <Result state={state} />
    </form>
  );
}
