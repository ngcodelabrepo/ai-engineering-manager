"use client";

import { useActionState } from "react";
import { closeComment, requestReview, type ReviewActionState } from "../../../../review-actions";

function Alert({ state }: { state: ReviewActionState }) {
  return state.error ? (
    <p role="alert" className="error">
      {state.error}
    </p>
  ) : null;
}

export function RequestReviewButton({ orgId, runId }: { orgId: string; runId: string }) {
  const [state, action, pending] = useActionState<ReviewActionState, FormData>(
    requestReview.bind(null, orgId, runId),
    {},
  );
  return (
    <form action={action} className="form">
      {state.confirm && (
        <>
          <p role="alert">{state.confirm}</p>
          <input type="hidden" name="confirm" value="yes" />
        </>
      )}
      <button type="submit" disabled={pending}>
        {pending ? "Starting…" : state.confirm ? "Confirm and review" : "Request another review"}
      </button>
      <Alert state={state} />
    </form>
  );
}

/** Resolve (non-blocking) or waive (blocking: approvers with MFA, with a reason). */
export function CommentActions(props: {
  orgId: string;
  runId: string;
  commentId: string;
  blocking: boolean;
}) {
  const how = props.blocking ? "waive" : "resolve";
  const [state, action, pending] = useActionState<ReviewActionState, FormData>(
    closeComment.bind(null, props.orgId, props.runId, props.commentId, how),
    {},
  );
  return (
    <form action={action} className="form row" aria-label={`${how} comment`}>
      {props.blocking && (
        <label>
          Reason to waive
          <input name="note" required maxLength={2000} />
        </label>
      )}
      <button type="submit" disabled={pending}>
        {props.blocking ? "Waive" : "Mark resolved"}
      </button>
      <Alert state={state} />
    </form>
  );
}
