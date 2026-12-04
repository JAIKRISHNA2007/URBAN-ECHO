# Stage 4 complaint APIs

> **Development checkpoint only. Deployment is not approved.** Keep the
> shared CIVIC CONNECT project unchanged until the Edge decoder and signed
> Storage integration tests pass and deployment is approved separately.

The existing authenticated `api` function accepts the Stage 4 actions with
the same v1 envelopes. Supabase Auth verifies the user JWT. The service-only
`civic_report_action` RPC derives active membership and village from the verified
user ID and checks staff or administrator permissions where required. The three
previous migrations, authentication actions, RLS policies, and private
`issue-media` bucket stay in place.

| Action                                             | Behavior                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `report_create`                                    | Creates an issue, report, initial event, audit row and retry receipt in one transaction. The server allocates both references. The issue starts as received and unassigned. With explicit consent and server-side `AI_ENABLED=true`, the same transaction queues an AI job. Manual review works with AI disabled. |
| `upload_reserve`                                   | Reserves an actor-owned path for JPEG, PNG or WebP up to 5 MiB. Resolution reservations require staff or admin. Reservations last 24 hours. Supabase issues a two-hour signed upload token with overwrite disabled.                                                                                               |
| `media_read`                                       | Signs an attached object for five minutes after authorization. The report owner or active same-village staff can read report evidence. Resolution images stay staff-only pending approved redaction.                                                                                                              |
| `admin_issues`, `admin_issue_get`                  | Staff list, filters and details are scoped to their village. Details include exact location and internal events. Anonymous reports omit the reporter name and all staff responses omit reporter account IDs.                                                                                                      |
| `admin_review`, `admin_assign`, `admin_transition` | Check the expected version under a row lock. Successful writes append history and audit entries. Workflow notifications contain only the issue reference and status. Assignment requires staff confirmation. The dedicated resolution and merge actions remain outside this implementation.                       |
| `my_reports`, `my_report_get`, `issue_get`         | Residents track their own reports. The community issue view shows reviewed and published information within the viewer's village. It omits exact coordinates, raw report text, and internal notes.                                                                                                                |

An active category rule and same-village team can suggest a route. If a
configured boundary excludes the pin, or an eligible team cannot be found, the
issue stays in unassigned review. Staff see the recommendation in the existing
internal event note. Assignment checks the team and optional assignee again and
requires an internal explanation for an eligible-rule override. A structured
recommendation field would require approval from the shared contract owners.

## Upload and retry behavior

Use the returned path and token with Supabase Storage's `uploadToSignedUrl`.
When submitting the report, pass the reservation IDs. The API checks reservation
ownership, purpose, expiry, and village before downloading bytes. It verifies
the file's declared MIME and exact byte count, checks its format and dimensions,
and requires a successful bounded WASM decode before computing a SHA-256 digest. The transaction verifies ownership and expiry again and consumes
each reservation once. Matching successful report retries return the stored
response without re-downloading images. Signed URLs and upload tokens stay out
of audit logs, notifications and request receipts.

Each image is limited to 5 MiB, 4096 pixels on either side, and four million
pixels in total. A report can supply at most three images and decodes them
sequentially, with one media-validation request active per Edge isolate. A
concurrent request in the same isolate receives retryable `unavailable`. The
preflight caps container segments at 1024 and JPEG scans at 32. Animated
PNG/WebP and PNG color profiles or compressed-text-capable chunks are excluded.
Storage downloads have a ten-second timeout. The decoder releases its bitmap
after validation. Native decode is subject to Edge worker resource limits and
cannot be interrupted by a JavaScript timer. Validation does not re-encode
uploads or strip metadata.

If a reservation replay returns a conflict, first check whether the original
upload or submission succeeded. Try the original report request ID with the
same payload if the object was uploaded. If the object is missing and the token
cannot be refreshed, get a new upload reservation using a new request ID.
Use a new report request ID only after replacing the prior submission payload
and checking that the prior submission did not succeed. Supabase fixes upload
token lifetime at two hours. The API declines to mint a token when too little
reservation time remains to cover that lifetime. Treat signed links as private
bearer capabilities until expiry. [Supabase signed upload documentation](https://supabase.com/docs/reference/javascript/storage-from-createsigneduploadurl)

## Local testing

With the pinned CLI, use a disposable isolated stack and the fictional
`supabase/seed.sql`. Apply the migrations on that stack, run
`npm run supabase -- test db`, and run the Edge suite:

```sh
bash supabase/functions/api/prepare-image-decoder.sh
deno check --config supabase/functions/api/deno.json --frozen supabase/functions/api/index.ts
deno test --allow-read=supabase/functions/api/image-decoder.wasm.br --config supabase/functions/api/deno.json --frozen supabase/functions/api
```

The concurrent test takes a local Unix socket directory, port and fixture
administrator. Its fixture rows are committed for visibility across two
connections. Run it only against a seeded disposable database and discard that
database afterwards.

```sh
bash supabase/tests/civic_reports_concurrency.sh "$local_pg_socket" "$local_pg_port" "$fixture_admin"
```

Run `npm run typecheck`, `npm run lint`, `npm run format:check`,
`npm run contracts:check`, `npm run security:secrets`, `npm run test`, and
`npm run test:e2e` for repository regression checks.

## Cloud validation results

The isolated PostgreSQL 17 run applied all four migrations and passed 126
pgTAP assertions, including 55 for Stage 4. Three database races cover matching
report retries, stale staff version checks, and two request IDs competing for
one media reservation. The losing media attempt leaves no report, issue,
attachment or successful receipt. The Deno suite passed 17 tests with genuine
synthetic JPEG, PNG and WebP images and invalid-body, MIME, truncation, file
size, dimension, pixel count and concurrent validation cases. Vitest passed
seven tests and Playwright passed the Chromium foundation smoke test. Type
checks, lint, formatting, contract parity and the repository secret scan passed.

## Deployment review and remaining integration

1. Review the new `civic_reports` migration, check that the target has all three
   earlier versions, and run a migration dry run on the approved deployment
   connection. Apply only this migration through a history-preserving method
   after separate approval. Keep fictional seeds local.
2. Deploy the updated `api` package after the migration, including
   `report-actions.ts` and `image-validation.ts` alongside the existing entry point, handler, verifier,
   config and contract modules. Keep JWT verification enabled and preserve the
   existing Auth and exact-origin configuration. Leave `AI_ENABLED` unset until
   the AI worker and redaction path are approved.
3. In an approved isolated stack or staging project, exercise signed upload and
   download through actual Storage, including overwrite attempts, missing
   objects, expiry, and wrong-user and wrong-village access. Rerun the Auth,
   CORS and security/performance checks after rollout. Hosted approvals for
   temporary accounts or villages are separate from deployment approval.

**Deployment is blocked on decoder compatibility and actual Storage transfers.**
Standalone Deno 2.8.3 decodes all three formats. Supabase Edge Runtime tags
`v1.79.5` and `v1.80.0` use `deno_canvas 0.51.0`, which exposes
`createImageBitmap` but accepts only RGBA8 PNG blobs. Checking whether that
global exists is insufficient. Run fixture decoding in the exact Edge runtime.
If that runtime cannot decode all supported formats, review and approve a
pinned WASM decoder and its codec licenses, advisories, bundle loading and
resource use before adding it. No decoder dependency was added in this change.
[Edge runtime dependency lock](https://github.com/supabase/edge-runtime/blob/v1.80.0/Cargo.lock)

The Cloud runner ran out of disk space while Docker prepared the Edge container.
Stopped local PostgreSQL test clusters were removed and the toolchain and
existing Docker resources were kept. Roughly 99 MiB was free after cleanup.

### Disposable Cloud runner

Use a fresh Linux runner with Node **22.22.2**, npm, Docker running, PostgreSQL
client tools, OpenSSL, and outbound HTTPS to npm and Supabase's container
registry. Require **10 GiB free** on the filesystem backing Docker and the
checkout. Use a private runner with no public ingress, no forwarded ports, and
no hosted Supabase secrets or linked project. Check that local ports 54320–54323
and the configured Edge inspector port are available.

From a fresh checkout of this checkpoint:

```sh
df -h .
docker info --format '{{.Driver}} {{.DockerRootDir}}'
npm ci
export SUPABASE_HOME="$(mktemp -d)"
npm run supabase -- --version
npm run supabase -- start
npm run supabase -- migration list --local
npm run supabase -- test db
```

Require CLI **3.4.0**, all four migrations, the fictional seed, and a healthy
Storage server. Check free space for the Docker data root through the runner
provider if it is outside the shell filesystem. Record the Edge and Storage
image tags and digests from Docker. Use only the local API
`http://127.0.0.1:54321`. Verify the seeded private `issue-media` bucket and its
5 MiB limit. Put only temporary values in a mode-0600 environment file outside
Git. The following commands create a local HMAC secret and start the function
with the repository's JWT verification setting:

```sh
umask 077
stage4_env="$(mktemp)"
{
  printf 'CIVIC_AUTH_HMAC_SECRET=%s\n' "$(openssl rand -base64 32)"
  printf '%s\n' 'CIVIC_ALLOWED_ORIGINS=http://127.0.0.1:5173' 'AI_ENABLED=false'
} > "$stage4_env"
npm run supabase -- functions serve api --env-file "$stage4_env"
```

In a separate shell use local Auth Admin credentials to create five fictional
users: two residents and one staff member in `DEMO-A`, one staff member in
`DEMO-B`, and an unenrolled user. Insert only the four corresponding active
memberships in the local database. Keep enrollment disabled. Call the local
Edge API as each user with their own JWT and the local publishable key. Keep
the local service key for setup and read-only assertions. Disable shell trace
and do not record tokens, passwords or signed URLs.

| Check                           | Expected result                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Genuine JPEG, PNG and WebP      | Reserve, upload with the SDK's `uploadToSignedUrl`, submit with `report_create`, request `media_read`, fetch the signed URL, and compare SHA-256 with the uploaded bytes. Run through the actual Edge container.                                                                                                                                                              |
| Invalid images                  | Exercise truncated and malformed bodies, MIME mismatch, size mismatch, payloads over 5 MiB, excessive dimensions and pixel counts. For rejected input, check zero new reports, issues or receipts and an unconsumed reservation.                                                                                                                                              |
| Upload capability               | Reject a substituted path, a tampered or missing token, direct anonymous and authenticated writes, and overwrite or replay with client upsert requested. Verify the original bytes remain unchanged.                                                                                                                                                                          |
| Viewer and attachment isolation | The report owner and same-village staff can sign attached evidence. Reject other residents, cross-village staff, unenrolled accounts, and direct private object reads. Try attaching another user's reservation with its ID.                                                                                                                                                  |
| Expiry                          | Request a signed download, wait past its five-minute TTL, then verify the original link fails and an authorized fresh link works. For the fixed two-hour upload TTL, wait past the original token's expiry and try it against its unused reservation. Separately backdate only a fictional reservation in the local database and verify no new token or attachment is issued. |
| Concurrency                     | Submit two request IDs for one uploaded reservation and verify only one report, issue, attachment and receipt. Retry an identical successful request and verify the original receipt.                                                                                                                                                                                         |

Stop the Edge process and local stack with `npm run supabase -- stop`. Remove
the temporary environment file and discard the runner and its test data. This
plan requires no new hosted project or paid resources.

### WASM decoder candidate if Edge decoding fails

Review `@jsquash/jpeg@1.6.0`, `@jsquash/png@3.1.1` and
`@jsquash/webp@1.5.0` as a pinned, per-format WASM option. Their npm packages
declare Apache-2.0 and total approximately 1.59 MiB unpacked. This is registry
metadata, so measure the actual bundled and compressed artifacts separately.
Verify embedded codec versions, license and notice obligations, provenance,
advisories and transitive packages, including WebP's
`wasm-feature-detect` dependency. Check exact asset resolution at Edge startup
with the deployment packaging method and without fetching executable code on
request. Keep dimension, byte, format and concurrency limits before decode.
Measure peak memory, CPU and cold-start cost for valid and malformed fixtures
near limits against the deployed Edge budget. Require all three formats and
the signed transfer matrix to pass. Installation and lockfile changes require
separate approval.
[jSquash source](https://github.com/jamsinclair/jSquash)

Use private images
only until image re-encoding, EXIF stripping and approved resolution redaction
are available. Abandoned object deletion needs a separate scheduled cleanup
through the Storage API. Public location display needs a reviewed approval
mechanism. The existing live frontend adapter's non-2xx error mapping remains
a coordination item with its owner. Personal administrator login, hosted role
testing and live browser authentication remain pending as recorded in the
bootstrap runbook.

## Manual GitHub Actions integration

`stage4-storage-integration.yml` is a separate, dispatch-only workflow. It
uses a standard GitHub-hosted `ubuntu-24.04` runner with read-only repository
permissions. It requires an owner-approved full SHA in the repository Actions
variable `STAGE4_APPROVED_SHA`, the same SHA as the dispatch input, and a
`feature/backend` ref resolving to that exact SHA. It checks ancestry against
the published Stage 4 checkpoint. The test checks 10 GiB free on the checkout
and Docker filesystems before setup and again before stack startup. The
working environment is the local stack only, with disposable accounts and
credentials, public enrollment closed, JWT verification enabled and AI off.

The harness verifies all four migrations and the private bucket, then submits
genuine JPEG, PNG and WebP via signed upload and calls the real Edge report
action. If a format fails, the run reports each codec result and stops before
the remaining matrix. A complete run checks signed transfers, denial and
overwrite cases, resource limits, ownership, village isolation, row counts
after failures, reservation and signed-link expiry, and concurrent and
idempotent attachment. The upload expiry test waits for the provider's real
two-hour lifetime. The job has a 180-minute cap and keeps raw diagnostics and
credentials on the runner. The cleanup step reports Edge and Storage image
tags and digests when available, stops only the disposable stack and deletes
temporary files. Abrupt job termination still discards the runner VM.

Local validation passed workflow linting, YAML policy checks, shell and Node
syntax checks, rejection of nonlocal stack settings, the secret scan, repo
formatting, type checking, contract parity and the Vitest suite. The real
Edge and Storage matrix is still pending. Native decoding in the selected Edge image
may fail as described above. No WASM codec is installed by this workflow.
Confirm the repository is public and uses the standard hosted runner before
dispatch. A larger runner or a private repository would require a new cost
review. The workflow skips private repositories and uploads no artifacts.

### Owner approvals before dispatch

1. Review the workflow and harness and separately authorize committing and
   pushing them to `feature/backend`. Record the final reviewed commit SHA.
2. Confirm repository Actions is enabled, the pinned checkout and setup-node
   actions are permitted, the repository remains public and the dispatcher
   has write access. Confirm standard hosted runner usage incurs no charges.
3. Separately approve a workflow-only change on the default branch. From
   `main`, prepare a narrow PR containing only
   `.github/workflows/stage4-storage-integration.yml` copied byte-for-byte from
   the reviewed feature revision. Review its diff and merge that PR through
   normal branch protection if approved. Keep the harness, migrations, app
   code and existing CI out of that PR. GitHub requires this registration for
   manual dispatch. The existing CI can run on the registration PR and on
   the eventual push to `main`. The Storage workflow requires manual dispatch.
4. Set repository **Settings → Secrets and variables → Actions → Variables →
   STAGE4_APPROVED_SHA** to the reviewed feature commit. With separate approval
   to run, open **Actions → Stage 4 Storage integration → Run workflow**,
   select `feature/backend`, and paste the same full SHA in
   `approved_revision`. A branch movement or missing approval variable fails
   preflight. Obtain a new approval before changing the allowed SHA.

### First isolated run diagnosis

Run 46371221298 passed the four migrations, fictional village and private
bucket checks, and signed uploads for JPEG, PNG and WebP. All three subsequent
`report_create` responses failed the old `EDGE_DECODE_OR_ATTACH` assertion.
That assertion treated every non-success as the same failure. An auth or
contract error, reservation preparation refusal, unreadable object,
MIME/size mismatch, invalid image, decoder exception, final database refusal
or response-schema error could all produce that label. The job used Edge
Runtime v1.79.5 and Storage API v1.98.8. Cleanup passed.
[First isolated run](https://github.com/JAIKRISHNA2007/URBAN-ECHO/actions/runs/46371221298)

The leading explanation is the Edge decoder. The exact Edge Runtime tag
pins `deno_canvas 0.51.0`. Its Blob decoder rejects JPEG and WebP before
calling Rust. The Rust PNG path accepts only RGBA8 output. The original PNG
fixture is a four-bit indexed-color PNG without an alpha table, so it does
not satisfy that requirement. All three fixtures decode under standalone
Deno 2.8.3. Source review establishes this incompatibility if the request
reaches native decode. The first run did not capture that milestone.
[Edge Runtime lockfile](https://github.com/supabase/edge-runtime/blob/v1.79.5/Cargo.lock)
· [Pinned decoder source](https://docs.rs/crate/deno_canvas/0.51.0/source/)

The diagnostic patch keeps the v1 error envelope and status mapping. Only
the isolated harness enables `CIVIC_LOCAL_MEDIA_DIAGNOSTICS=true`, and the
Edge entry point also requires an HTTP loopback or allowlisted local Kong
hostname. A failed report request can then carry a fixed
`x-civic-report-stage` header for authentication, request contract,
reservation RPC, Storage download, image preflight, native decode, digest,
attachment RPC or response contract. The harness requires the diagnostic
header on a malformed local report probe and prints only mapped stage labels
and allowlisted public error codes. It never emits raw responses, file
contents, SQL errors or credentials.

Independent failure paths worth measuring include the exact MIME and byte
size on the downloaded Blob and a valid signed upload followed by a failed
object read. The harness checks stored bytes, MIME and size separately for
failed fixtures, submits a fictional text-only report to exercise the
request and write path without Storage, and adds an RGBA8 PNG control when
any primary fixture fails. An RGBA8 control pass cannot satisfy the original
three-format gate. The attachment RPC separately rechecks the reservation
under lock and validates its verified digest before writing. A failed RPC
or response schema remains independently identifiable.

The minimal diagnostic follow-up is a separately approved isolated run
containing the patch and a newly reviewed activation mechanism. The existing
push trigger has already consumed the pinned parent transition. Do not
rerun it or change its gate as part of diagnosis. In the new run, require the
malformed-report probe, collect the three original fixture stages and the
text-only and RGBA8 controls, and record the actual image tags. A
`STORAGE_DOWNLOAD` or `ATTACHMENT_RPC` result calls for fixing that stage
before treating the original failure as decoder-only.

If the run reaches `NATIVE_DECODER`, the proposed compatibility fix is a
pinned WASM decode path behind the existing format, byte, dimension, pixel
and concurrency checks. Candidate package metadata was rechecked for
`@jsquash/jpeg@1.6.0`, `@jsquash/png@3.1.1` and
`@jsquash/webp@1.5.0`. They declare Apache-2.0 and total about 1.59 MiB
unpacked. WebP declares `wasm-feature-detect` as a dependency. Before
adoption, review the actual embedded codec revisions, patch/advisory status
and notices, pin transitive versions, bundle WASM assets without runtime
network fetching, and measure decoded dimensions, memory, cold start and
CPU in Edge v1.79.5. Adding these dependencies and testing the full signed
Storage matrix require separate approval. No decoder package was installed
for this diagnosis.

### WASM implementation and packaging

The diagnostic run confirmed `NATIVE_DECODER` for all three primary fixtures
while text-only registration and independent Storage byte checks passed.
The jSquash candidate was rejected. Its published sources pin libwebp to
a 2020 revision that predates the critical WebP fix and PNG to 0.17.10.
The backend uses the JavaScript glue and ImageMagick 7.1.2-35 x86 WASM from
`@imagemagick/magick-wasm@0.0.46`. The preparation script pins the hashes of
the glue, declarations, WASM, license and notices. It ships only that WASM
build, compressed with Brotli. The runtime caps decompressed output at the
verified original size. The package's Apache-2.0 license and NOTICE are
included as static files.
Only JPEG, PNG and WebP reads are permitted by the WASM policy. Delegates,
filters, disk spill and indirect input are disabled, and preflight image
limits still apply. The decoder rejects warnings and disposes decoded images.

Before serving or bundling, run
`bash supabase/functions/api/prepare-image-decoder.sh`. Include the generated
WASM as a static file through the pinned CLI's local bundler and check that
the resulting bundle fits the platform's 20 MB local bundle limit. Use CLI 3.4.0
with `--use-docker` and verify Docker is running before deployment so the CLI
uses the local bundler. Server-side bundling has a 5 MB limit. Deployment
requires separate approval.

The isolated ImageMagick run decoded and attached all three formats on Edge
Runtime v1.79.5. Its signed-download test stopped at the harness origin
guard. The follow-up harness only maps a signed path for the private bucket
from the known isolated Docker gateway to loopback and still rejects other
origins. The full follow-up run includes the provider's actual two-hour
upload expiry and remains the release evidence for the Storage matrix.
[WASM decode run](https://github.com/JAIKRISHNA2007/URBAN-ECHO/actions/runs/46373015101)
· [Full follow-up run](https://github.com/JAIKRISHNA2007/URBAN-ECHO/actions/runs/46373282111)

The full isolated run passed, including the actual upload-token expiry.
The packaging follow-up preserves the exact WASM and JavaScript decoder
bytes. It verifies package size and runs a short Edge decode, attachment
and signed download smoke test with the final static asset.

#### Advisory reachability

- **GHSA-4cmr-g39q-mh38.** Patch `e41876e` changes pixel-cache handlers
  installed by `ReadStream`. The wrapper passes a byte array to
  `MagickImage_ReadBlob`, which enters `BlobToImage` and ordinary
  `ReadImage`. The allowed JPEG, PNG and WebP readers do not enter
  `ReadStream` or install those handlers.
  [Upstream patch](https://github.com/ImageMagick/ImageMagick/commit/e41876eb4ad4d2bdac696036a7d589b962ee976a)
- **GHSA-qw9c-mq27-w844.** Patches `2c5232a` and `e02a72f` correct two
  one-column cases in `GetQuantumExtent`: unpacked Gray at depth 10 and
  `CbYCrYQuantum`. The wrapper reads dimensions and does not export
  pixels. PNG's import path does call this helper, but it uses Gray,
  GrayAlpha, RGBA, Index or RGB and normalizes supported depths to 8 or 16.
  The JPEG and WebP read paths do not use the affected cases.
  [First patch](https://github.com/ImageMagick/ImageMagick/commit/2c5232a5384f601329723c5b19d1dcfa0e8f69d1)
  · [Follow-up patch](https://github.com/ImageMagick/ImageMagick/commit/e02a72fb4ba0555f6503c8c381d162760c863b7a)

These two vulnerabilities were excluded by source-path review for the
current decode-only operation. Retain the format, operation and resource
limits. Reassess before enabling export, transformation, streaming or
other coders. Upgrade the pinned dependency when a maintained patched WASM
distribution is available.

The offline release check ran the CLI 3.4.0 Docker bundler path on Edge Runtime
v1.79.5 and applied the CLI's EZBR compression settings. The raw ESZip was
19,992,824 bytes, including the verified 4,744,421-byte Brotli WASM asset.
The would-be upload body was 6,248,187 bytes with SHA-256
`a1c2f0ce57d7633daaea7f86653c3d12506687d2083240139749b2aa9dd4661d`.
Both measurements were below the 20 MB local limit. No deployment request
was sent. On that runner, pinned CLI 3.4.0 served the packaged function and
verified JPEG, PNG and WebP decode, attachment, authorized signed downloads
and direct private-read denial. Cleanup passed. The earlier full run covers
the two-hour expiry and remaining Storage and workflow cases. No validation
limits or image decoder bytes changed between those checks.
[Offline release check](https://github.com/JAIKRISHNA2007/URBAN-ECHO/actions/runs/46429119665)

### API-only recovery after run 47350693796

Production recorded version 20261130052954. The CLI statement digest is
`365d98c20a7e360b7f02121b30df29e911d725dcb71296dd252112c69580ed2a`.
Preserve all four entries. The historical migration workflow is exhausted.

The original CLI invocation omitted hosted mutation consent. Pinned CLI 3.4.0
accepts the hidden Docker flag, but an unattended invocation without consent
exits before bundling or upload. Reproduced using fictional credentials,
a dummy project and a loopback API address. The production job discarded
its temporary CLI stderr, so its original provider output is unavailable.

The dedicated recovery workflow pins the same release and Docker image and
checks the reviewed ESZip, embedded decoder and compressed artifact digest.
It uses the single-function binary PATCH endpoint used by the pinned CLI's
Docker updater. This avoids the CLI's automatic source-upload fallback when
Docker becomes unavailable. It requires Edge Function write access on the
existing token. It has no migration, source-upload, create or prune command.
All database queries run inside read-only transactions. After an ambiguous
transport failure, inspect the live version and artifact metadata before any
further action. Never print a token, provider response body or connection URI.
After success verify version, JWT, exact-origin CORS, scoped reads and Edge logs
without creating production records.

Proposed first-attempt recovery tag: `civic-stage4-api-e7d8b9b-recovery1`.
Retain the protected environment, independent approval and existing secrets.
