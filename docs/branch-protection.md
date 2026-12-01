# Branch protection for `main`

Agents and the Claude GitHub App never merge or push to `main` directly. GitHub enforces that with a
ruleset. Setting it needs repository admin rights, so the owner applies it once.

## Steps

1. Repository **Settings → Rules → Rulesets → New ruleset → New branch ruleset**.
2. **Name:** `main protection`. **Enforcement status:** Active.
3. **Target branches → Add target → Include default branch.**
4. **Bypass list:** leave empty (not even admins), so the rules apply to everyone.
5. Turn on these rules:
   - **Restrict deletions**
   - **Block force pushes**
   - **Require linear history** (optional; keeps history readable with squash merges)
   - **Require a pull request before merging**
     - Required approvals: **1**
     - Dismiss stale approvals when new commits are pushed: **on**
     - Require conversation resolution before merging: **on**
   - **Require status checks to pass**
     - Require branches to be up to date before merging: **on**
     - Add these checks (they appear after the first CI run on a PR):
       - `TypeScript (lint, typecheck, test, build)`
       - `Flutter (analyze, test)`
       - `SAST (Semgrep)`
       - `Dependency audit`
       - `Secret scan (gitleaks)`
6. **Create.**

## Settings → General → Pull Requests

- Allow **squash merging** only; untick merge commits and rebase merging.
- Tick **Automatically delete head branches**.

## Settings → Code security

- Turn on **Dependabot alerts** and **Dependabot security updates** (free on private repos).
- **Secret scanning push protection** and **CodeQL** need GitHub Code Security on private repos.
  The `Security` workflow covers both with Semgrep and gitleaks, so this is optional.

## Note on approvals

With one person on the repo, GitHub will not let you approve your own pull request. Until a second
reviewer exists, either set required approvals to **0** (CI checks still gate every merge) or add
a second account as a reviewer.
