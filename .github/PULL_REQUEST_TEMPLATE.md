# Pull Request

<!--
MANDATORY / WAJIB DIPATUHI.
Fill in every section. Do not delete sections; write "N/A" when not applicable.
PRs that ignore required sections may be closed without review.
PR title MUST follow Conventional Commits: <type>(<scope>): <summary>.
-->

## Summary

<!--
- What changes and why (problem -> solution), 1-3 sentences.
- Link the issue: "Fixes #123" or "Refs #123".
-->

## Type of change

Mark exactly one primary type. This checkbox records intent only — Semantic Release versioning is determined by the commit messages (Conventional Commits), not by this checkbox. The checked type must match the type in the relevant commit or squash commit message.

- [ ] `feat` — new feature (minor)
- [ ] `fix` — bug fix (patch)
- [ ] `perf` — performance improvement (patch)
- [ ] `docs` — documentation only
- [ ] `style` — formatting only
- [ ] `refactor` — behaviour-preserving change
- [ ] `test` — tests only
- [ ] `chore` — build, package, CI, tooling

- [ ] `BREAKING CHANGE` — incompatible change (major); migration steps are in Summary. Checking this box alone does not make a major release: the relevant commit or squash commit must carry a `BREAKING CHANGE: ...` footer or `!` after the type (e.g. `feat!: ...`).

## Scope

- [ ] Frontend presentation (`frontend/app/**` UI, components, hooks)
- [ ] Next.js route handlers / server actions (`route.ts`, `route.js`)
- [ ] Backend (`backend/**`, `mcp-server/**`, server data/validation/auth)
- [ ] Supabase (`supabase/**`: migrations, RLS, RPC, pgTAP)
- [ ] CI / workflows / tooling
- [ ] Documentation / ADR

## ADR

- [ ] I reviewed existing ADRs in `docs/decisions/`
- [ ] No new architectural decision required
- [ ] New ADR added at `docs/decisions/NNN-title.md` (next sequential number)
  - [ ] ADR contains Status, Context, Decision, Alternatives Considered, Consequences

## Verification

Run every check after your last edit and paste exact commands + results.
"Reasoned through it" is not evidence.

- [ ] Unit/integration tests: `<command>` — result
- [ ] Build / typecheck / lint: `<command>` — result
- [ ] `pnpm lint:md` (when Markdown changed) — result
- [ ] Edge cases from the request exercised: `<how>`

### UI changes (when applicable)

- [ ] Screenshot or recording attached (light + dark theme)
- [ ] Checked at mobile width (320 px) and desktop
- [ ] Keyboard/focus behaviour and contrast verified

### Database changes (when applicable)

- [ ] Migration files listed and reversible
- [ ] RLS/grants impact stated
- [ ] pgTAP or SQL tests added/updated

## Release impact

- Push to `dev` triggers the Semantic Pre-release (`rc`) workflow.
- Merge to `main` triggers the production release workflow.
- [ ] Release impact understood; `BREAKING CHANGE` migration documented if checked above

## Checklist

- [ ] PR title and every commit follow Conventional Commits
- [ ] Commits are scoped to this change; no unrelated files or junk (`.omp/`, backups, debug output)
- [ ] No secrets, credentials, or tokens committed
- [ ] Docs updated where user-visible behaviour changed
- [ ] Review requested from the maintainer; findings fixed on `dev` (or a feature branch PR'd into `dev`) and re-requested
