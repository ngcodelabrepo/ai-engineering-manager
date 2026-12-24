# GitHub App

The platform works on customer repositories as a **GitHub App**. Agents never hold GitHub
credentials: they clone and push through the platform's **git proxy**, which only lets them
update branches under `ai/`. Only the platform merges (MA-13).

## How access is limited

| Layer              | What it limits                                                                                                                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App permissions    | Contents, pull requests and issues read/write; checks read; statuses write; workflows write and actions read (MD-3). No administration.                                                   |
| Installation       | Only the repositories the owner selects when installing.                                                                                                                                  |
| Installation token | Minted per request for **one** repository, with only `contents` (+ `metadata`). Cached ≤ 55 min.                                                                                          |
| Git proxy token    | Platform-signed, 1 hour, one project, `read` or `push`, and a push prefix inside `refs/heads/ai/` (per ticket later, e.g. `refs/heads/ai/t-7/`).                                          |
| Git proxy          | Refuses any push that updates a ref outside the prefix, deletes a branch, pushes a tag, or is signed. The whole push is refused (atomic) and GitHub never sees it. Every push is audited. |
| Ruleset on `main`  | Defence in depth: see [branch-protection.md](branch-protection.md).                                                                                                                       |

GitHub cannot restrict an App token to a branch, which is why the proxy exists.

## Create the App (once)

1. Create a test repository, e.g. `ngcodelabrepo/aiem-sandbox`, with a README so `main` exists.
2. **ngcodelabrepo → Settings → Developer settings → GitHub Apps → New GitHub App**:
   - **Name:** unique, e.g. `aiem-ngcodelab`. **Homepage URL:** `http://localhost:3000`.
   - **Callback URL:** empty. **Request user authorization (OAuth):** off.
   - **Setup URL:** `http://localhost:3000/github/setup`, **Redirect on update:** on.
   - **Webhook:** off for local use (GitHub cannot reach localhost). See _Webhooks_ below.
   - **Repository permissions:** Contents _Read and write_, Pull requests _Read and write_,
     Issues _Read and write_, Checks _Read-only_, Commit statuses _Read and write_,
     Workflows _Read and write_ and Actions _Read-only_ (both MD-3, Flutter CI),
     Metadata _Read-only_. Everything else _No access_.
   - **Where can this GitHub App be installed?** Only on this account.
3. Note the **App ID** and the **slug** (the name in the App's URL).
4. **Generate a private key** and keep the `.pem` outside the repository, e.g. `~/.aiem/github-app.pem`.
5. Install the App on `ngcodelabrepo`, **Only select repositories → aiem-sandbox**.

## Configure

In the local `.env` (never commit it):

```
GITHUB_APP_ID=123456
GITHUB_APP_SLUG=aiem-ngcodelab
GITHUB_APP_PRIVATE_KEY_PATH=/Users/<you>/.aiem/github-app.pem
GIT_PROXY_TOKEN_SECRET=<openssl rand -hex 32>
```

For deployed environments, put the PEM itself in the GitHub secret `GITHUB_APP_PRIVATE_KEY`.
Only `apps/api/src/deps.ts` reads the key (a test enforces this). The API and the worker must
share `GIT_PROXY_TOKEN_SECRET`.

## Connect and link

1. Organisation page → **GitHub → Connect GitHub** (needs MFA). GitHub asks which repositories;
   it then returns to `/github/setup`, which records the installation for that organisation.
2. Project page → **Repository → Link a repository**, pick the repository.

## Check it against real GitHub

```
pnpm --filter @aiem/api test:github-live
```

This pushes one `ai/live-check-…` branch to `GITHUB_TEST_REPO` (default
`ngcodelabrepo/aiem-sandbox`), checks that a push to `main` is refused by the proxy, and deletes
the branch. It never runs in CI.

## Webhooks (later)

GitHub must reach `POST /api/v1/github/webhooks`. Once the API has a public URL (or through a
forwarding service), switch the App's webhook on with that URL, set a secret, put the same secret
in `GITHUB_WEBHOOK_SECRET`, and subscribe to: Pull request, Push, Check run, Check suite, Issues.
Signatures are verified (HMAC-SHA256) and each delivery is stored once. Uninstalling the App or
removing a repository from it unlinks the affected projects.

## Changing the App's permissions later

MA-11 publishes the quality gates as the commit status `aiem/quality-gates`, which needs
**Commit statuses: Read and write**. For an App created with read-only statuses:
**GitHub App → Permissions & events → Commit statuses → Read and write → Save**, then accept
the new permission on the installation (**Settings → GitHub Apps → Configure → Review request**).
Until then the platform still enforces the gates itself; only the GitHub status is missing.

MD-3 ([ci-workflow.md](ci-workflow.md)) needs two more for Flutter repositories:
**Workflows: Read and write**, to propose `.github/workflows/aiem-flutter.yml` on an `ai/` branch
(GitHub requires it for any file there), and **Actions: Read-only**, to list a run's CI artifacts.
Add them the same way, then accept them on the installation. The installation tokens still
ask for `workflows` only when writing a workflow file, and for `actions` only when listing
artifacts.

For customer repositories, add `aiem/quality-gates` as a required status check on the default
branch, so nobody (person or bot) can merge past a failed gate on GitHub either.
