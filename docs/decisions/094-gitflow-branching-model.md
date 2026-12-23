# ADR-094: GitFlow Branching Model

## Status

Accepted

## Supersedes

None.

## Context

The repository is public on GitHub. Two long-lived branches exist:

- `main`: production. Pushes to `main` trigger `.github/workflows/release.yml`, which runs semantic-release and publishes a stable release.
- `dev`: integration and pre-release. Pushes to `dev` run the same workflow and publish `rc` versions.

Before this decision, `dev` had drifted 111 commits behind `main`. Feature PRs targeting `dev` therefore carried unrelated history: PR #83 showed 113 commits and 306 files, while its own change was 2 commits. No branch protection was active on `main` or `dev`.

`release.yml` pushes `chore(release)` commits to `main` and `dev` with `GITHUB_TOKEN` (`persist-credentials: false`, `@semantic-release/git`). Any rule that blocks that push breaks releases.

## Decision

- `main` is production. It receives merges from `dev` (releases) and from hotfix branches.
- `dev` is the integration branch (GitFlow `develop`). It keeps the name `dev` because `release.yml`, CI workflows, and AGENTS.md depend on it.
- Feature branches use the existing `feat/*` and `fix/*` prefixes. They branch from `dev` and merge into `dev` through a PR.
- Hotfix branches branch from `main` and merge into `main`. The fix is then back-merged into `dev`.
- After every release, `main` is back-merged into `dev` through a PR (`chore: sync dev with main ...`), so `dev` does not drift.
- `release/*` branches are not used. semantic-release derives versions from commits.
- GitHub ruleset `gitflow-protect-main-dev` (ID 30292632, active) applies to `main` and `dev`. It blocks non-fast-forward pushes (force-push) and branch deletion. It has no bypass actors and does not require pull requests, so the release bot can keep pushing `chore(release)` commits.

## Alternatives Considered

- **Rename `dev` to `develop`:** rejected. CI triggers and AGENTS.md reference `dev`. The rename adds churn and no behavior change.
- **Require pull requests on `main` and `dev`:** rejected for now. `GITHUB_TOKEN` cannot bypass a PR requirement, so release commits would fail. A GitHub App bypass would need a new secret and was not verified.
- **No protection:** rejected. The repository is public, and a force-push to `main` would rewrite deployed history and break release tags.
- **Point feature PRs at `main`:** rejected. Merging to `main` triggers a production release.

## Consequences

Positive:
- Feature PRs contain only their own commits.
- Force-push and deletion of `main` or `dev` are blocked by GitHub.
- Back-merging after each release keeps `dev` from drifting again.

Trade-offs and risks:
- Anyone with write access can still push directly to `main` or `dev`. The PR flow is a convention, not enforced by GitHub.
- The ruleset has no bypass actors, so an emergency force-push needs the ruleset edited first.
- Back-merges create merge commits. The sync PR #84 produced no new version tag on `dev`, but this is only observed once.
- `*.json` user exports at the repository root are ignored through `.gitignore` (`/u.json`, `/users.json`), because they contain Supabase Auth user PII.

## Related Notes

- `.github/workflows/release.yml`, `.releaserc.json`
- `AGENTS.md` (Conventional Commits, release branches)
- PR #83 (`feat/statement-year-grouping`), PR #84 (`chore/sync-dev-with-main`)
