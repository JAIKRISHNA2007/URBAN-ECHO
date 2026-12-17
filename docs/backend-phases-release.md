# Stages 4–8 release sequence

## Current release decision — 5 December 2026

Stage 4 production recovery succeeded in [run 47533032875](https://github.com/JAIKRISHNA2007/URBAN-ECHO/actions/runs/47533032875).
Supabase independently returned ACTIVE v4, JWT verification enabled and EZBR SHA-256
`a1c2f0ce57d7633daaea7f86653c3d12506687d2083240139749b2aa9dd4661d`.
All four migration versions are present. All 19 application tables have RLS enabled;
the reporting RPC is service-only, the issue-media bucket is private and notifications
are published. Approved-origin OPTIONS returned 204 with the exact loopback origin;
unapproved-origin OPTIONS returned 403 without an allow-origin header. Missing and
invalid JWTs both returned 401 from the gateway (wildcard CORS on the error response).
The checked Edge logs had zero BOOT_ERROR messages after deployment.

**Stage 4 administrator acceptance complete.** The Somangalam administrator
reported seven passes in the private notebook pinned to `1bc95809a1e0ace5a9c0a812e47df32aedcfe4ec`.
The checks covered password sign-in, identity, staff directory, own reports,
admin queue, direct membership-table denial and logout.

After project resume, the Management API reports ACTIVE version 5 with JWT
verification enabled. Its EZBR digest matches the Stage 4 recovery digest
above, and its function ID and update timestamp match the pre-resume listing.
The listings establish the version change but do not identify the internal
event that incremented it. The proposed consolidated guard requires this
exact version and digest before migration and version 6 with the consolidated
digest after the single update.

**Reward policy approved.** The project owner confirmed team agreement on the
policy implemented by the pinned engagement migration. At resolution the earliest
report on the canonical issue earns 10 points. Each accepted feedback entry earns
2 points. Repeated events cannot duplicate awards. Withdrawing acceptance reverses
that feedback award. Rejection reverses outstanding awards on the issue through
append-only ledger entries. Installing engagement activates these triggers.

**Advisor review:** intentional deny-by-default tables have no client policy.
The security-definer warnings include public.rls_auto_enable(), an event-trigger
function. Verify its platform ownership before any grant change. Review leaked
password protection before a public pilot. Unindexed foreign keys and unused
indexes are informational; use measured plans and production volume to prioritize.

## Consolidated backend release candidate

Release source `f990e039da89c6a6dfdacc0cb8888e990325b410` is pinned independently
of the workflow revision. [Credential-free measurement run](https://github.com/JAIKRISHNA2007/URBAN-ECHO/actions/runs/47533599394)
used CLI 3.4.0 and the digest-pinned Docker Edge Runtime. Raw ESZip 19,997,434 bytes;
embedded decoder 4,744,421 bytes; compressed upload 6,256,886 bytes; SHA-256
`11e028724d5eca53ca258f848c08537378e5cb4349688c2f64db23b1cb45cd03`.
The release job rebuilds and verifies these values before any write.

1. Confirm recovery access and preserve the v4 artifact manifest and dashboard release.
2. The exact tag rule `civic-stages5-8-f990e03` is present in `civic-connect-stage4`. Independent review is required, self-review is prevented and administrator bypass is disabled. Recheck the protections, unused tag and reviewed workflow revision containing the corrected guard before activation. Obtain explicit approval for both migrations and the binary update. The independent reviewer then reviews one protected job. Reuse the existing environment token and TLS-verified database URI.
3. The job checks the four-entry history, v5 Stage 4 digest, permissions, new object names and exact two-file dry run. It applies civic_operations followed by civic_engagement, verifies history, RLS and RPC permissions, then updates the existing api once and checks ACTIVE v6, JWT and the measured digest.
4. After release, check me, village-scoped admin queue, notifications_list, admin_analytics and rewards_get using authorized existing sessions. Verify approved/unapproved CORS, 401/403 responses, logs and advisors. Compare API 5xx rates and analytics latency with staging; avoid production test records.
5. Release the matching dashboard through its owning team's hosting pipeline after backend verification. Native Tamil and assistive-technology review, map provider terms/attribution and citizen integration remain owner sign-offs. Cron is currently absent in production. Enable it and install the reviewed 15-minute escalation job only after SLA/notification approval. Keep AI and Firebase delivery disabled until their own integrations are accepted.
6. Stop on any failure. Read migration history and live API metadata first. If only operations is recorded, retain it and review an engagement-only roll-forward. If both migrations are recorded and upload fails, recover only the API. If v6 fails functional checks, stop scheduling/delivery and use a separately authorized protected binary restoration of the reviewed v4 digest; verify its new version and keep both migration records. Restoring v4 does not disable reward/outbox triggers. Review a forward database correction if those affect records. Do not rerun the tag.

### Migration acceptance evidence

The workflow checks both SQL file digests before applying, preserves the first
four history entries and checks the new versions and names. Also compare the two
new hosted statement digests after migration. The expected values below come
from the [CLI 3.4.0 statement splitter](https://github.com/supabase/cli/blob/ac6b3b6b68d76e1a70d5f9b0073fea7524b80374/apps/cli/src/command-internal/sql-split.ts)
on the pinned sources. The same calculation reproduced the recorded Stage 4
digest. Hosted verification of these two entries is pending.

- `20261202090000 civic_operations` — 11 statements, SHA-256 `e1c432ec1384a84f9a20e4f24c6a2eeafef1149a99195c6d331154b7a9f030e7`
- `20261202090100 civic_engagement` — 25 statements, SHA-256 `6f4db2036fc04217963a1e58c310e17f5962dcbdca1568f0b8a09e9cfa650737`

```sql
select version, name, cardinality(statements) as statement_count,
       encode(sha256(convert_to(array_to_string(statements, chr(10)), 'UTF8')), 'hex') as digest
from supabase_migrations.schema_migrations
where version in ('20261202090000', '20261202090100')
order by version;
```

Stop acceptance on any discrepancy and inspect history before any further action.

## Historical preparation and evidence

1. Keep Stage 4 postponed until its protected certificate preflight passes and a separate production review approves its pinned migration and Docker-bundled API.
2. In an isolated staging database with the four prior migrations, apply civic_operations followed by civic_engagement. Verify service-only RPC grants, RLS and immutable receipts. Run the SQL operations suite with fictional data.
3. Bundle the updated API with its pinned decoder. Verify JWT enforcement, exact CORS, active membership and two-village isolation. Smoke test report review, assignment, resolution, feedback, voting and approved duplicate decisions.
4. Deploy the reviewed admin routes with live configuration and an approved attributed map style. Test authenticated English and Tamil navigation, own-notification Realtime invalidation and polling fallback against staging. Coordinate citizen login, inbox, reward screens and the existing service worker with their owner.
5. Enable pg_cron in staging and run supabase/operations/schedule-escalations.sql as the migration owner. Inspect job history and verify an overdue fixture alerts once per recipient and deadline.
6. For optional push, bind the browser adapter to Firebase Messaging with the existing service worker and public VAPID key. Disable the subscription before logout. Schedule the trusted Node FCM worker with server-only SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and FCM_SERVICE_ACCOUNT_JSON. Verify opt-in, denied permission, invalid-token cleanup and real device receipt in staging before enabling delivery.
7. Review advisor findings, migration checksums, artifact size, the changed resolution upload path, signed-in browser tests and rollback with owners. Approve production separately. Roll back application artifacts first, unschedule the escalation job and stop the push process if needed. Preserve records and migration history.

Stage 4 preflight guards are pinned to its four-file release. The subsequent release uses its own manifest and migration baseline. Historical map cells aggregate approved public-visible issues on a 0.001-degree grid. The team approved staff resolution as verification of the initial contribution.

## Production gates and dependency order

1. Freeze the release manifest (Git SHA, ordered migration versions and SHA-256 digests, Docker-bundled function artifact and frontend build). Record the current hosted migration history, function version and previous deployable artifacts. Confirm recovery access and retain the existing protected-environment reviewer gate.
2. Obtain isolated signed-in acceptance for the release delta, including a real staff resolution photo and Tamil browser checks. Preserve the successful earlier Storage expiry and Realtime evidence.
3. After production approval, run the protected Stage 4 preflight using the official CA and hostname verification. Stop on baseline drift. Apply only the reviewed civic_reports migration, verify history and permissions, then deploy the pinned Stage 4 API with JWT verification and its static decoder. Check authenticated me, unauthorized requests, exact-origin CORS and logs before proceeding.
4. Under the approved subsequent release manifest, apply civic_operations then civic_engagement. Verify migration history, grants, notification RLS/publication and advisor findings before deploying the matching API and dashboard. Review query plans for queue filters and historical hotspot aggregation against representative staging volume before making capacity claims.
5. Verify existing data and scoped reads without synthetic production records. Enable the reviewed escalation schedule only after deduplication and job-owner checks. Keep Firebase and AI workers disabled pending their respective owner sign-offs. On failure, stop at the recorded version and restore the last compatible application artifact. Use a reviewed forward migration for database corrections. Preserve evidence, production records and migration history.

## Release review following run 47124335922

**Stage 4 only.** The prepared read-only workflow accepts a first attempt on the newly created exact tag `civic-stage4-preflight-e7d8b9b-readiness1`, expected workflow run number 5, and still checks out the pinned Stage 4 release. The tag was unused when reviewed. Do not reuse a historical tag. The repository owner must allowlist the exact tag in the existing protected environment and verify the reviewer, self-review and bypass rules before activation. Recheck the next run number at activation. Preserve the separate production approval. The CLI metadata validator consumes stdout, keeps warnings on stderr and rejects malformed JSON, incorrect JWT configuration, status or version. The next read-only check must still establish current production state and TLS trust.

**Artifacts and migration order.** The historical Stage 4 Docker bundle was 19,992,824 bytes raw, with a 4,744,421-byte Brotli WASM asset and a 6,248,187-byte upload body. Remeasure the later API from its actual release SHA with CLI 3.4.0 and the pinned Docker image. Its import graph has changed. Retain the raw and upload sizes, hash, static asset proof, license and manifest. Keep `verify_jwt` enabled. Use the Stage 4 tag only for `20261130052954_civic_reports`. In the later release dry-run exactly `20261202090000_civic_operations` followed by `20261202090100_civic_engagement`. Verify table RLS, service-only RPC grants, publication, migration history and statement digests before the matching API. Do not extend the four-migration guard to deploy six files from one checkout.

**Operational acceptance.** Monitor API 401/403 versus unexpected 5xx, slow analytics requests, Storage signing/decoding errors, missed notification invalidations and Cron job history. Log only counts, timings and fixed error labels. Verify existing report and auth reads after each artifact boundary. If a migration succeeds and a function deploy fails, retain migration history, stop the workflow, and inspect the deployed version before deciding whether to restore the last compatible function. Unschedule a failing job, preserve records, and require review for any corrective migration.

## Performance evidence

The disposable PostgreSQL 17.12 fixture contained 10,000 fictional issues and 10,000 linked reports across two villages (8,000/2,000). Four concurrent clients shared the actor in the larger village. These are warm local measurements on one runner. They do not predict hosted Free-plan latency.

| Operation                                   | Direct RPC p50 / p95 | Loopback v1 HTTP handler p50 / p95 |
| ------------------------------------------- | -------------------- | ---------------------------------- |
| First 20 issues                             | 3.0 / 29.7 ms        | 51.4 / 74.1 ms                     |
| Analytics covering all 8,000 village issues | 115.3 / 342.8 ms     | 279.3 / 484.1 ms                   |

Each RPC completed 200 checked transactions. Each HTTP case completed 40 valid responses. The HTTP harness exercised request validation, the real SQL and response serialization with a fixture identity and one local psql process per request. It excludes Supabase Auth, Kong, PostgREST, TLS, network distance and cold starts. The standalone first-page key query used `issues_village_updated`, touched five shared buffers and read 21 rows. Analytics aggregates all matching rows and materializes hotspot cells. Monitor time windows and response size as history grows. No new index was justified by the measured queue plan. This read workload does not establish write throughput.

To reproduce, use an isolated Unix-socket cluster with the repository's local test roles, six migrations and fictional seed. Name the empty application database `civic_volume_fixture`. Load `tests/performance/dashboard-volume.sql` as fixture owner. Export PGHOST (absolute socket directory), PGPORT, PGUSER, PGDATABASE and a role selection for `service_role`. Run `bash tests/performance/dashboard-rpc.sh` with PostgreSQL 17 tools on PATH. Run the Deno HTTP harness with the API deno.json, environment access for PGHOST and PGDATABASE, permission to execute psql, and loopback networking. Dispose of the entire fixture cluster afterward. Do not run either benchmark against a linked project.
