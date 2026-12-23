# Statement Reader Service (pilot, ADR-094)

Lightweight pull-based worker that lets the Muse read bank e-statements
for **one allowlisted account**, replacing the Modal/docTR
`document-reader-service` deployment for that account while docTR stays as
fallback. Fastify + TypeScript was chosen over NestJS: the workload is a poll
loop, a localhost-only health endpoint and a CLI, so Nest's module/DI surface
would be disproportionate.

## Why pull-based

The Muse VM has no public inbound path (and its Tailscale client is
outbound-only), so the frontend cannot POST to this service and the agent
cannot be called synchronously. Instead:

```text
Frontend (allowlisted account only)
  -> upload file to private bucket statement-reader-jobs (<user_id>/<job_id>.<ext>)
  -> insert statement_reader_jobs row (pending)
Worker (this service, on the Muse VM)
  -> polls Supabase outbound, claims one job via claim_statement_reader_job
     (lease + attempt cap, FOR UPDATE SKIP LOCKED)
  -> downloads the file to $STATEMENT_READER_WORK_DIR/<job_id>/document.<ext>
     (dir 0700, file 0600) and writes marker.json with status "ready"
Muse hook
  -> watches the work dir for ready markers and wakes the agent
Agent
  -> reads the document, writes result JSON, submits it with the CLI below
Frontend
  -> polls job status; a done result enters the existing intermediate review;
     nothing is saved before the user confirms there
```

## Layout

```text
backend/statement-reader-service/
├── src/config.ts    # env config, fail-closed, localhost-only health bind
├── src/jobs.ts      # job state machine + claimability + error-code hygiene
├── src/result.ts    # result schema + balance identity validation
├── src/markers.ts   # local job markers (hook wake-up contract)
├── src/supabase.ts  # privileged client factory
├── src/worker.ts    # poll/claim/download loop + GET /health on 127.0.0.1
├── src/cli.ts       # agent CLI: list | complete | fail
├── tests/           # node:test unit tests (no secrets, no network)
├── deploy/          # example systemd unit (no secrets inside)
└── Dockerfile       # reproducibility image; pilot target is the VM itself
```

## Configuration

See `.env.example`. Required: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
(service role, or a future scoped credential with access to
`statement_reader_jobs`, its RPCs and the `statement-reader-jobs` bucket).
Provide it through the secure entry flow into an operator-managed environment
file with mode `0600` outside the repository. Never commit it and never paste
it into chat. Without it the worker refuses to start.

The pilot is enabled per account in the **frontend** deployment with the
server-only `STATEMENT_READER_PILOT_USER_IDS` allowlist (comma-separated
Supabase user UUIDs). Empty/unset = pilot off for everyone.

## Run

```bash
npm install
npm test          # unit tests, no secrets needed
npm run build
npm start         # worker + health on http://127.0.0.1:8791/health
```

## Agent CLI

```bash
# Ready jobs waiting to be read (paths are local to the VM)
node dist/cli.js list

# Submit a validated result. Schema errors are fatal; a balance mismatch is
# fatal unless explicitly flagged, in which case it is stored as a warning
# the reviewer sees in the intermediate review form.
node dist/cli.js complete <jobId> <result.json> [--allow-balance-mismatch]

# Mark a job failed with a short machine-readable error code
node dist/cli.js fail <jobId> <error_code>
```

Result JSON shape (same bank-statement shape as the frontend `OCRResult`;
`rawText` is deliberately not accepted):

```json
{
  "bank": "Bank Jago",
  "statementPeriod": "01/12/2026",
  "openingBalance": 1000000,
  "closingBalance": 1250000,
  "items": [
    {
      "date": "2026-12-01T09:00:00+07:00",
      "name": "Salary",
      "amount": 500000,
      "type": "income",
      "category": "Transfer",
      "bank": "Bank Jago"
    }
  ]
}
```

On `complete`/`fail` the CLI deletes the storage object and the local copy.
If storage deletion fails, the marker flips to `cleanup_pending` and the
worker sweep retries it on later polls. Logs carry job ids and status codes
only — never statement content, filenames or credentials.

## Deploy on the Muse VM (systemd)

1. Apply the migration `supabase/migrations/20261223000001_statement_reader_pilot.sql`
   to Supabase (operator action; not done by this repo change).
2. Build here: `npm install && npm run build`.
3. Create the environment file outside the repo, e.g.
   `~/.config/statement-reader/env` with mode `0600`, containing the two
   required variables (credential via secure entry, not chat).
4. Install `deploy/statement-reader.service.example` as a system unit
   (adjust paths; the guest boots a minimal `default.target`), then
   `systemctl daemon-reload && systemctl enable --now statement-reader`.
5. Verify locally: `curl http://127.0.0.1:8791/health`.
6. Set `STATEMENT_READER_PILOT_USER_IDS` in the frontend deployment to the
   owner's Supabase user UUID and redeploy the frontend.
7. Configure a Muse hook that watches
   `$STATEMENT_READER_WORK_DIR/*/marker.json` for `status: "ready"` and wakes
   the agent with the job id. The hook needs no credentials; it only reads
   local markers.

### Recovery after VM replacement

Job state lives in Supabase, not on the VM, so nothing is lost: pending jobs
stay pending and expired leases are re-claimed. After a replacement, restore
the checkout and the environment file, rebuild, reinstall the unit and the
hook, and start the worker. Local job directories from before the replacement
are disposable — the worker re-downloads on re-claim. Verify with the health
endpoint and one end-to-end pilot job before trusting it again.

## Limits

- One active job per user (DB-enforced), 4 MiB upload cap, PDF/JPEG/PNG/WebP
  by magic bytes (frontend), lease 30 minutes by default, max 3 attempts.
- Asynchronous by design: latency includes the poll interval and agent
  wake-up. The frontend polls for up to 15 minutes before telling the user
  the job may still finish later.
- Single-account pilot. Extending beyond the owner needs a fresh privacy,
  capacity and terms review (ADR-094).
