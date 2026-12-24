# ADR-094: Pull-based statement-reader pilot on the Muse VM (single-account)

## Status
Accepted (pilot)

## Supersedes
Partially supersedes ADR-013, ADR-015 and ADR-016 for the pilot account only:
for that account, bank statements may be read by the statement-reader pilot
instead of the Modal/docTR `document-reader-service`. The docTR service, its
frontend extractor and the per-bank parsers remain in place as the fallback
for every other account and whenever the pilot is disabled. ADR-091/092
trust boundaries are preserved and extended, not replaced.

## Context
The current bank-statement pipeline uploads a document synchronously to the
Modal GPU docTR service (ADR-013/015), receives raw OCR text, and parses it
with per-bank regex parsers plus a text-LLM fallback. That means GPU cold
starts, Modal proxy credentials and layout-sensitive parsing for documents
that a vision-capable agent can read directly as structured data.

The account owner wants a lightweight replacement backend, deployed on the
Muse VM, where the Muse itself reads the e-statement, initially for
the owner's account only. Two hard constraints shape the design:

1. The Muse VM has no public inbound path. The deployed frontend cannot
   POST to a service running there, and the VM's Tailscale client is
   outbound-only. Any design that needs an inbound HTTP call to the VM
   cannot work.
2. The agent is not a synchronous API. It cannot be called inside a request;
   it must be woken up, read the document, and write the result back
   asynchronously.

## Decision
Add an asynchronous, pull-based pilot:

1. **Job table and private bucket** (`statement_reader_jobs`,
   `statement-reader-jobs` bucket). The frontend server action validates the
   vault session, a server-only allowlist
   (`STATEMENT_READER_PILOT_USER_IDS`, empty by default = pilot off), file
   size (4 MiB) and magic bytes exactly like the existing OCR action, then
   uploads the file under `<user_id>/<job_id>.<ext>` and inserts a `pending`
   job row. RLS lets a user create and read only their own jobs; there is no
   authenticated UPDATE/DELETE path.
2. **Worker** (`backend/statement-reader-service/`, Fastify + TypeScript).
   NestJS was considered and rejected as heavier than this workload needs:
   the worker is a poll loop, a localhost-only health endpoint and a CLI.
   Fastify is used only for the health endpoint; there is no inbound API.
   The worker polls Supabase outbound, claims one job at a time through the
   service-role-only `claim_statement_reader_job` RPC (lease with expiry and
   attempt cap, `FOR UPDATE SKIP LOCKED`), downloads the file into a
   persistent local work directory with `0700`/`0600` permissions, and
   writes a `marker.json` (`status: "ready"`) that a Muse hook watches
   to wake the agent.
3. **Agent read + validated write-back.** The agent reads the document,
   produces JSON in the existing `OCRResult` bank-statement shape, and
   submits it through the worker CLI. The CLI validates the schema (Zod,
   strict) and the balance identity
   `openingBalance + income - expense = closingBalance`; a mismatch is only
   accepted with an explicit flag and is recorded as a warning that the
   review UI surfaces. Completion/failure goes through lease-owner-checked,
   service-role-only RPCs. After a terminal state the CLI deletes the
   storage object and the local copy; a cleanup sweep retries failed
   deletions. Logs carry job ids and status codes only, never statement
   content.
4. **Frontend polling + existing review.** The scanner gains an opt-in
   asynchronous mode (shown only when the server says the account is
   allowlisted) that polls job status and feeds a `done` result into the
   same intermediate review form as the synchronous path. Nothing is saved
   before the user confirms, exactly as today. When the allowlist is empty
   the UI and behaviour are unchanged and docTR remains the only path.
5. **Deployment.** The worker runs on the Muse VM under systemd with
   credentials supplied through an operator-managed environment file
   (mode `0600`, outside the repository, never in the unit file). The
   worker credential is the Supabase service-role key (or a future scoped
   credential with equivalent job-table/bucket access) provided through the
   secure entry flow, not pasted into chat or committed. A Dockerfile is
   provided for reproducibility, but the pilot target is the VM itself.
   Recovery after VM replacement is a documented operator step: restore
   the work directory and environment file, reinstall the unit, and let
   expired leases be re-claimed; jobs are never lost because the source of
   truth is the job table, not the VM.

## Alternatives Considered
- **Keep Modal/docTR as the only path.** Rejected for the pilot account:
  GPU cold starts and layout-sensitive regex parsing are the pain being
  removed. Kept as fallback during the pilot.
- **Vision LLM API backend (Gemini/Claude/OpenAI/Mistral/Groq).** Viable and
  provider-agnostic, but the owner explicitly wants the Muse's own
  reading ability for the pilot and no new provider key/cost. Revisit if
  the pilot graduates beyond one account.
- **Deploy on the owner's VPS next to the MCP server.** Technically cleaner
  (real inbound HTTP), rejected by the owner in favour of the Muse VM.
- **HTTP inbound to the Muse VM (direct or via Tailscale).** Impossible:
  no public inbound path and the Tailscale client is outbound-only.
- **Public relay/webhook bridge into the VM.** Rejected: it would put
  financial documents through a third-party relay and add a fragile,
  unaudited trust boundary (ADR-091).
- **NestJS.** Rejected as disproportionate for a poll loop + health
  endpoint + CLI; Fastify + TypeScript keeps the dependency surface small.

## Consequences
- Positive: no GPU, no Modal cold start and no per-bank regex parsing for
  the pilot account; structured results with deterministic balance
  validation; the existing intermediate review and save flow are reused;
  the feature is fail-closed (empty allowlist = off) and single-account.
- Negative: processing is asynchronous and latency is unbounded (poll
  interval + agent wake-up); if the VM is being replaced, jobs wait rather
  than fail. The worker holds a privileged Supabase credential on the VM,
  which must be provisioned and rotated by the operator. The agent reading
  statements is a personal pilot, not a multi-tenant service: extending it
  to other users would need a fresh privacy, capacity and terms review.
- The job file exists in three places transiently (storage bucket, VM work
  directory, agent context) and is deleted from the first two on terminal
  states; the result JSON remains on the job row for the owner's review
  until the owner deletes it through a future retention job (not in pilot
  scope).

## Related Notes
- Migration: `supabase/migrations/20261223000001_statement_reader_pilot.sql`
- Frontend: `frontend/features/receipts/actions/statement-reader.ts`,
  `frontend/lib/ocr/statement-reader-pilot.ts`,
  `frontend/features/receipts/hooks/use-ocr-scanner.ts`,
  `frontend/features/receipts/components/ScanDialog.tsx`
- Backend: `backend/statement-reader-service/` (README has deploy, systemd
  and recovery instructions)
- Fallback preserved: `backend/document-reader-service/`,
  `frontend/lib/ocr/doctr.ts`, `frontend/lib/ocr/processor.ts`
- Coverage: CI runs the backend suite with Node V8 coverage and uploads it
  to Codecov under the `backend` flag alongside the frontend report;
  `codecov.yml` ignores only non-code artefacts (docs, SQL migrations,
  lockfiles, env examples, container/systemd definitions), never
  application TypeScript.
