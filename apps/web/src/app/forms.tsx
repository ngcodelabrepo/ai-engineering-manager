"use client";

import { useActionState } from "react";
import { createOrg, createProject, type FormState } from "./actions";

export function CreateOrgForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(createOrg, {});
  return (
    <form action={action} className="card form">
      <h2>Create an organisation</h2>
      <label>
        Name
        <input name="name" required maxLength={200} placeholder="NGCodeLab" />
      </label>
      <label>
        Slug
        <input
          name="slug"
          required
          pattern="[a-z0-9][a-z0-9\-]{1,62}"
          title="2-63 lowercase letters, digits or hyphens"
          placeholder="ngcodelab"
        />
      </label>
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
      <button type="submit" disabled={pending}>
        {pending ? "Creating…" : "Create organisation"}
      </button>
    </form>
  );
}

export function CreateProjectForm({ orgId }: { orgId: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(
    createProject.bind(null, orgId),
    {},
  );
  return (
    <form action={action} className="card form">
      <h2>New project</h2>
      <label>
        Project name
        <input name="name" required maxLength={200} />
      </label>
      <label>
        Description
        <textarea name="description" rows={3} maxLength={5000} />
      </label>
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
      <button type="submit" disabled={pending}>
        {pending ? "Creating…" : "Create project"}
      </button>
    </form>
  );
}
