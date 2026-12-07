"use client";

import { useActionState } from "react";
import { LANGUAGES, type Language } from "../lib/languages";
import {
  connectGitHub,
  linkRepository,
  setRepositoryLanguage,
  unlinkRepository,
  type GitHubActionState,
} from "./github-actions";

function Errors({ state }: { state: GitHubActionState }) {
  return state.error ? (
    <p role="alert" className="error">
      {state.error}
    </p>
  ) : null;
}

export function ConnectGitHubButton({ orgId, again }: { orgId: string; again: boolean }) {
  const [state, action, pending] = useActionState<GitHubActionState>(
    connectGitHub.bind(null, orgId),
    {},
  );
  return (
    <form action={action} className="form">
      <button type="submit" disabled={pending}>
        {pending ? "Opening GitHub…" : again ? "Add or change repositories" : "Connect GitHub"}
      </button>
      <Errors state={state} />
    </form>
  );
}

export function LinkRepoButton(props: {
  orgId: string;
  projectId: string;
  installationId: string;
  repositoryId: number;
  label: string;
}) {
  const [state, action, pending] = useActionState<GitHubActionState>(
    linkRepository.bind(
      null,
      props.orgId,
      props.projectId,
      props.installationId,
      props.repositoryId,
    ),
    {},
  );
  return (
    <form action={action}>
      <button type="submit" disabled={pending} aria-label={props.label}>
        {pending ? "Linking…" : "Link"}
      </button>
      <Errors state={state} />
    </form>
  );
}

export function UnlinkRepoButton({ orgId, projectId }: { orgId: string; projectId: string }) {
  const [state, action, pending] = useActionState<GitHubActionState>(
    unlinkRepository.bind(null, orgId, projectId),
    {},
  );
  return (
    <form action={action} className="form">
      <button type="submit" disabled={pending}>
        {pending ? "Unlinking…" : "Unlink repository"}
      </button>
      <Errors state={state} />
    </form>
  );
}

/** MC-1: choose the project's language when detection got it wrong (admins, with MFA). */
export function LanguageForm(props: {
  orgId: string;
  projectId: string;
  language: Language | null;
  source: "detected" | "manual" | null;
}) {
  const [state, action, pending] = useActionState<GitHubActionState, FormData>(
    setRepositoryLanguage.bind(null, props.orgId, props.projectId),
    {},
  );
  return (
    <form action={action} className="form" aria-label="Language">
      <label>
        Language
        <select
          name="language"
          defaultValue={props.source === "manual" && props.language ? props.language : "detect"}
        >
          <option value="detect">Detect from the repository</option>
          {LANGUAGES.map((l) => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save language"}
      </button>
      {state.saved && <p role="status">Language saved.</p>}
      <Errors state={state} />
    </form>
  );
}
