# ADR-113: Repository Markdown Linting

## Status

Accepted

## Context

Markdown files are edited across the repository, while application linting is scoped to individual workspaces. Documentation changes need a lightweight, repeatable check without coupling documentation quality to application lint workflows. Generated files and dependency artifacts should not become lint targets.

## Decision

Add root-level `npm run lint:md` and `npm run lint:md:fix` commands backed by `markdownlint-cli2` and `.markdownlint-cli2.jsonc`. Keep the commands separate from application lint scripts. Run them in a dedicated GitHub Actions workflow for Markdown and relevant root tooling changes on `main` and `dev`, with manual dispatch available.

The lint scope excludes generated output and dependency artifacts. Specific lint rules remain defined by the root configuration rather than this decision record.

## Alternatives Considered

- Run Markdown linting inside the existing application CI workflows: rejected because documentation checks would remain coupled to unrelated application jobs.
- Rely on editor-only Markdown extensions: rejected because they do not provide a consistent repository or CI check.
- Lint generated and dependency artifacts: rejected because those files are not maintained source Markdown.

## Consequences

- Markdown quality receives a fast, dedicated CI check.
- Contributors can run the same check locally and apply supported automatic fixes.
- The root repository gains a small tooling dependency and configuration to maintain.
- Rule changes can evolve in the root configuration without revising this architectural decision.
