import Link from "next/link";
import {
  api,
  ApiError,
  handlePageError,
  type CiWorkflowStatus,
  type GitHubOverview,
  type GitHubRepo,
  type RepositoryLink,
} from "../../../../../../lib/api";
import {
  CiWorkflowForm,
  LanguageForm,
  LinkRepoButton,
  UnlinkRepoButton,
} from "../../../../../github-buttons";

export const dynamic = "force-dynamic";

/** Choose the GitHub repository this project builds in (needs MFA: it grants write access). */
export default async function RepositoryPage({
  params,
}: {
  params: Promise<{ orgId: string; projectId: string }>;
}) {
  const { orgId, projectId } = await params;
  const path = `/orgs/${orgId}/projects/${projectId}/repository`;
  let github: GitHubOverview;
  let link: RepositoryLink | null = null;
  let ci: CiWorkflowStatus | null = null;
  let ciError: string | null = null;
  const repos: { installationId: string; account: string; repos: GitHubRepo[] }[] = [];
  try {
    github = await api<GitHubOverview>(`/orgs/${orgId}/github`);
    link = await api<RepositoryLink>(`/orgs/${orgId}/projects/${projectId}/repository`).catch(
      (err: unknown) => {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      },
    );
    if (link?.profile.language === "dart") {
      try {
        ci = await api<CiWorkflowStatus>(
          `/orgs/${orgId}/projects/${projectId}/repository/ci-workflow`,
        );
      } catch (err) {
        // Shown in place of the card, so a failing API call is not silent.
        ciError = err instanceof Error ? err.message : String(err);
      }
    }
    for (const i of github.installations.filter((x) => !x.suspended)) {
      repos.push({
        installationId: i.id,
        account: i.accountLogin,
        repos: await api<GitHubRepo[]>(`/orgs/${orgId}/github/installations/${i.id}/repositories`),
      });
    }
  } catch (err) {
    handlePageError(err, path);
  }

  return (
    <>
      <p>
        <Link href={`/orgs/${orgId}/projects/${projectId}`}>← Back to project</Link>
      </p>
      <h1>Repository</h1>
      {link && (
        <section className="card">
          <p>
            Linked to <strong>{link.fullName}</strong> (default branch {link.defaultBranch}). Agents
            push only to branches under <code>ai/</code>; only the platform merges.
          </p>
          <UnlinkRepoButton orgId={orgId} projectId={projectId} />
        </section>
      )}
      {link && (
        <section className="card" aria-label="Language profile">
          <h2>Language</h2>
          <p>
            Runs use <strong>{link.profile.label}</strong>
            {link.languageSource === "manual"
              ? " (chosen by an admin)."
              : link.language
                ? " (detected from the repository)."
                : " (nothing recognisable was found, so TypeScript is used)."}{" "}
            Sandbox image <code>{link.profile.image}</code>; package hosts{" "}
            {link.profile.allowHosts.map((h, i) => (
              <span key={h}>
                {i > 0 && ", "}
                <code>{h}</code>
              </span>
            ))}
            .
          </p>
          <LanguageForm
            orgId={orgId}
            projectId={projectId}
            language={link.language}
            source={link.languageSource}
          />
        </section>
      )}
      {ciError && (
        <section className="card" aria-label="CI workflow">
          <h2>CI workflow</h2>
          <p className="empty">Could not read the CI workflow status: {ciError}</p>
        </section>
      )}
      {ci?.eligible && (
        <section className="card" aria-label="CI workflow">
          <h2>CI workflow</h2>
          <p>
            A GitHub Actions workflow for this Flutter app: analyze and tests, integration tests on
            an Android emulator, and an iOS build without code signing. Once it is on the default
            branch, the quality gates wait for its checks:{" "}
            {ci.checks.map((c, i) => (
              <span key={c}>
                {i > 0 && ", "}
                <code>{c}</code>
              </span>
            ))}
            .
          </p>
          {ci.installed ? (
            <p>
              <code>{ci.path}</code> is on the default branch.
            </p>
          ) : ci.proposal?.state === "open" ? (
            <p>
              Proposed in <a href={ci.proposal.url}>pull request #{ci.proposal.number}</a>, waiting
              for you to review and merge it.
            </p>
          ) : (
            <>
              {ci.proposal && (
                <p className="empty">
                  Pull request <a href={ci.proposal.url}>#{ci.proposal.number}</a> was{" "}
                  {ci.proposal.state === "merged"
                    ? "merged, but the file is no longer there"
                    : ci.proposal.state}
                  .
                </p>
              )}
              {ci.otherWorkflows.length > 0 && (
                <p>
                  The repository has its own workflows (
                  {ci.otherWorkflows.map((w, i) => (
                    <span key={w}>
                      {i > 0 && ", "}
                      <code>{w}</code>
                    </span>
                  ))}
                  ), so it is left alone unless you choose to add this one alongside them.
                </p>
              )}
              <CiWorkflowForm
                orgId={orgId}
                projectId={projectId}
                otherWorkflows={ci.otherWorkflows}
              />
            </>
          )}
        </section>
      )}
      {!github.configured && (
        <p className="empty">The GitHub App is not configured on this server.</p>
      )}
      {github.configured && repos.length === 0 && (
        <p className="empty">
          Connect GitHub from the <Link href={`/orgs/${orgId}`}>organisation page</Link> first.
        </p>
      )}
      {repos.map((group) => (
        <section key={group.installationId} className="card">
          <h2>{group.account}</h2>
          <ul className="list" aria-label={`Repositories in ${group.account}`}>
            {group.repos.map((r) => (
              <li key={r.id}>
                <span>
                  {r.fullName} {r.private && <span className="tag">private</span>}
                </span>
                {r.linkedProjectId === projectId ? (
                  <span className="tag">linked</span>
                ) : r.linkedProjectId ? (
                  <span className="tag">used by another project</span>
                ) : (
                  <LinkRepoButton
                    orgId={orgId}
                    projectId={projectId}
                    installationId={group.installationId}
                    repositoryId={r.id}
                    label={`Link ${r.fullName}`}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
