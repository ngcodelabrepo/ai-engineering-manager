"use client";

import { useActionState } from "react";
import {
  addRequirement,
  startArchitecture,
  startPlanning,
  type ActionState,
} from "../../../../architecture-actions";

export function AddRequirementForm({ orgId, projectId }: { orgId: string; projectId: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(
    addRequirement.bind(null, orgId, projectId),
    {},
  );
  return (
    <form action={action} className="form">
      <label>
        Requirement
        <textarea name="body" required maxLength={10000} rows={2} />
      </label>
      <label>
        Kind
        <select name="kind" defaultValue="functional">
          <option value="functional">Functional</option>
          <option value="non_functional">Non-functional</option>
          <option value="constraint">Constraint</option>
        </select>
      </label>
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
      <button type="submit" disabled={pending}>
        {pending ? "Adding…" : "Add requirement"}
      </button>
    </form>
  );
}

export function GenerateArchitectureButton({
  orgId,
  projectId,
}: {
  orgId: string;
  projectId: string;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(
    startArchitecture.bind(null, orgId, projectId),
    {},
  );
  return (
    <form action={action} className="form">
      {state.confirm ? (
        <>
          <p role="alert">{state.confirm}</p>
          <input type="hidden" name="confirm" value="yes" />
          <button type="submit" disabled={pending}>
            {pending ? "Starting…" : "Confirm and generate"}
          </button>
        </>
      ) : (
        <button type="submit" disabled={pending}>
          {pending ? "Starting…" : "Generate architecture"}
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

export function GeneratePlanButton({ orgId, projectId }: { orgId: string; projectId: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(
    startPlanning.bind(null, orgId, projectId),
    {},
  );
  return (
    <form action={action} className="form">
      {state.confirm ? (
        <>
          <p role="alert">{state.confirm}</p>
          <input type="hidden" name="confirm" value="yes" />
          <button type="submit" disabled={pending}>
            {pending ? "Starting…" : "Confirm and generate"}
          </button>
        </>
      ) : (
        <button type="submit" disabled={pending}>
          {pending ? "Starting…" : "Generate tickets"}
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
