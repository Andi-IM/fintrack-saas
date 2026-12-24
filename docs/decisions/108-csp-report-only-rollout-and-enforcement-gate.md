# ADR-108: CSP Report-Only Rollout and Enforcement Gate

## Status

Proposed

## Supersedes

Partially supersedes ADR-098 decision 4 (rollout). ADR-098 keeps the response-header design, the policy and the `FINTRACK_CSP_ENFORCE` switch. It replaces the unqualified "until violations are reviewed" condition with the explicit gate below. Preserves ADR-098 decisions 1–3 and 5, and ADR-104 (jitless Zod is a precondition for enforcement).

## Context

ADR-098 introduces a per-request nonce CSP built in `frontend/proxy.ts`. It starts in `Content-Security-Policy-Report-Only` so that real traffic can be observed before anything is blocked. Its rollout rule says only "until violations are reviewed in deployment". That is not enough to decide when enforcement is safe. The policy touches OAuth redirects, Supabase REST/Realtime/Storage, PDF preview in an iframe, Recharts, Next.js bootstrap scripts, and the Web Worker/blob paths used by the OCR and upload UI. A wrong guess blocks the login or the scan flow for every user.

Two facts shape the gate:

1. Report-only violations are visible in the browser console and in any `report-to`/`report-uri` sink. This repo has no CSP report collector. Adding one sends browser-side data, including page URLs, to a new third party or table, which needs its own privacy decision. This ADR does not add one. Evidence therefore comes from console observation on a deployment and from scripted browser runs that capture console messages.
2. Enforcing the policy without `'unsafe-eval'` depends on ADR-104. Without the jitless Zod switch, Zod's schema probe reports a violation on normal pages.

## Decision

1. **Report-only first.** Every HTML response carries `Content-Security-Policy-Report-Only` with the ADR-098 policy and a fresh nonce. `FINTRACK_CSP_ENFORCE` is unset in every environment until the gate below passes. Development never receives the production policy.
2. **Observation window.** Before enforcement, run one full pass on a production-equivalent deployment (a Vercel preview is acceptable for the first pass; production enforcement requires an observation on the production deployment itself). The pass must cover:
   - GitHub OAuth login and the callback redirect back to `/`;
   - dashboard and the cash-flow, receipts, statements, and investments pages, including soft navigation between them;
   - receipt scan (JPEG/PNG upload and compression), bank statement scan (PDF), and the review/save path;
   - PDF preview in the statement frame;
   - investments settings export/import and the browser extension sync endpoint;
   - Recharts rendering on the dashboard and investments pages;
   - the telemetry scripts (Analytics/SpeedInsights) after the sanitizer change for issue #92 Fase 1.
3. **Gate to enforce.** Enforcement is enabled only when all of the following hold for the observed deployment:
   - zero violations on the flows above, or each violation is classified and resolved: a legitimate origin is added to the policy only with a recorded real request that needs it; a nonce or inline-script issue is fixed in code; an unexpected third-party request is removed;
   - no `script-src` or `unsafe-eval`-related violation remains, which proves ADR-104 is in effect;
   - the Supabase origin in `connect-src`, `img-src` and `frame-src` is parsed from `NEXT_PUBLIC_SUPABASE_URL`, and the observed requests match that origin;
   - the observation record (date, deployment URL, flows, violation list, and resolution per item) is attached to the enforcement PR.
4. **Enforcement is a separate change.** Turning enforcement on is its own PR or deployment step that references the observation record. It sets the flag, not the policy. The policy is not edited in the same PR.
5. **Rollback.** If enforcement blocks a flow in production, the flag is removed and the deployment is rebuilt or redeployed so the report-only header returns. A rollback is not a policy weakening; the policy stays as it is.
6. **Unverified items stay unverified.** Until the production observation is recorded, the issue checkbox for the CSP stays open. A preview or local run does not close it.

## Alternatives Considered

- **Enforce immediately with the flag.** Rejected: an unseen third-party origin or an inline script outside the nonce path would block login or upload for every user at once.
- **Add a CSP report endpoint now.** Rejected for this phase: it creates a new sink for browser-side data and needs its own retention and privacy decision. It can be added later as a separate ADR if console observation proves insufficient.
- **Enforce only after a fixed time period.** Rejected: elapsed time proves nothing about coverage. The gate uses flows and violations, not days.
- **Use hashes or `'unsafe-inline'` scripts to avoid the observation step.** Rejected by ADR-098 for the reasons recorded there.

## Consequences

- Positive: enforcement happens only after named flows have been exercised, and each allowed origin has a recorded reason.
- Negative: the first pass is manual and slower than a single flag change. Observation has to be repeated after any change to the policy or to a third-party integration.
- Risk: console observation can miss violations that appear only on flows not in the list. Any flow added later is added to the observation list in the same PR that introduces it.
- Operational: Vercel environment changes take effect on new deployments. The rollback path therefore includes a redeploy, not only an env edit.

## Related Notes

- ADR-098 (headers and nonce CSP), ADR-104 (jitless Zod), ADR-097 (server-only E2E mode).
- `frontend/proxy.ts`, `frontend/lib/csp.ts`, `frontend/next.config.ts`.
- Issue #92, Fase 1 (CSP item and its verification steps).
