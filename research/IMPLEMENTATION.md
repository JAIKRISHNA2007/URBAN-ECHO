# AI and Research implementation record

Baseline: feature/ai at 83a5825. Package A, sections 8, 11, 13 and 14 of PROJECT_SPEC.md.

| Stage | Deliverable                                                                                               | Verification                                                                                               |
| ----- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1     | Inspect foundation, ownership, synchronized ports and dependencies                                        | Verify exact branch tip, contract drift and scope                                                          |
| 2     | F03/F05 server-only structured Gemini triage, normalized separate embeddings, SHA-256, safe failure codes | Offline REST fixtures, missing/invalid input, timeout and malformed responses                              |
| 3     | F04/F06 bounded duplicate ranking, priority components and routing recommendation                         | T07/T09 boundary, uncertainty and grouping fixtures                                                        |
| 4     | F03–06 worker handling a single lease at a time through existing ports                                    | T06/T19 injected DB and provider, failure and retry budget, late completion, authorization                 |
| 5     | F20 reproducible offline research methods, five baselines, labels, metrics and run provenance             | Explicitly synthetic engineering smoke run, leakage and metric tests                                       |
| 6     | Integration review                                                                                        | Type checks, Deno and Python suites, foundation checks, browser test, ownership audit and local milestones |

## Foundation findings

The edge contract mirrors the frontend contract. The DB/auth/API directories contain boundary notes only. getAiInput must enforce current consent and provide only authorized redacted text/sanitized bytes. The port does not carry location accuracy, search radius, issue identity or aggregate priority inputs. completeAiJob cannot accept ranked candidates, prompt version, hash reuse or score components. Do not add a parallel write path. Resolve these seams with the backend owner or have the transaction implement equivalent behavior before scheduling. Real SQL concurrency, report durability and browser manual fallback require the integrated backend and UI. Keep P1 voice/rewards and P2 forecasting deferred while P0 integration is open.

## Progress

- Verified feature/ai against the published branch SHA. Reviewed the specification, ownership, shared schemas/ports, fixtures, CI and setup. No dependency or shared-contract change planned.
- Implemented triage-v1, separate 768-dimensional normalized embeddings, exact-byte hashing, reuse review flags, hybrid-v1 duplicate ranking, score breakdown and local routing. Nine offline Deno tests passed.
- Implemented an injected private worker handler with bounded attempts, invalid-JSON retry, safe errors and lease-token forwarding. Five worker tests passed with a deterministic DB/provider. Live smoke is explicit and was not invoked.
- Added production environment gating and tested denied, disabled and missing-key invocations. Added exact threshold/band boundary tests. Foundation Chromium coverage verifies the shell makes no private worker or Gemini request.
- Froze the synthetic engineering manifest, implemented five common-pool baselines and classification/severity/operational metrics, and exercised leakage, denominator and abstention checks. Approved study data and model outputs remain outstanding.

## Integration readiness report · 29 November 2026

**Disposition.** The package is ready for AI/backend interface review and isolated integration. P0 still needs the service-only DB/auth adapters and a staff/resident workflow that can demonstrate the persisted result. The worker exports a configured handler and currently has no deployed or scheduled listener.

| Feature / acceptance        | Verified here                                                                                                                                                                                                                | Remaining acceptance evidence                                                                                                                                                                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F03 / T06                   | Strict triage-v1 schema, consent-safe input port shape, multimodal request allowlist, missing key, timeout, invalid JSON, safe error codes, manual failure signal, WebP classification without an unsupported embedding call | Backend rechecks current consent and redaction before supplying evidence. Verify report persistence through failure/opt-out and visible manual review in the real UI. Verify approved model access, retention terms and quotas.                      |
| F04 / T07, T08              | Separate normalized vectors, cosine/model compatibility, radius and cutoff, available-weight scoring, conflict/uncertainty, per-issue grouping and top five. Retrieval helper calls the frozen nearby-report port.           | Verify same-village/status/time eligibility in PostGIS, transactionally store and display suggestions, recheck target eligibility and preserve staff decisions. Test a real stale or cross-village merge and vote coalescing with the backend owner. |
| F05                         | Exact SHA-256, cross-issue reuse flag, allowlisted spam/review flags and staff-only outputs                                                                                                                                  | Backend attachment hash alignment, authorized hash lookup, rate limits and moderation queue.                                                                                                                                                         |
| F06 / T09                   | Exact score band boundaries, staff severity precedence, severity-five exception, bounded unique support/report/age inputs, active local routing                                                                              | Verify DB aggregates, recomputation on vote/merge/age, and official priority preservation in a transaction.                                                                                                                                          |
| F20 / T19                   | One claim per invocation, no secret read before authorization, token forwarding, retry ceiling and ambiguous completion handling using a test port                                                                           | Concurrent real SQL sessions, lease expiry and reclaim, stale-token rejection, quota across concurrent invocations, Cron and atomic result/notification writes.                                                                                      |
| T20, T23                    | Live-mode frontend build and local Chromium shell tests, drift and secret checks, production dependency audit                                                                                                                | Staging deployment, HTTPS/device checks, migration-from-empty, RLS and advisor review.                                                                                                                                                               |
| F15, F16 / T21, T22 and F19 | P1 voice/rewards and P2 forecasts deferred under the P0-first rule                                                                                                                                                           | Voice needs consent, server audio validation, recording UI and Tamil evaluation. Rewards need an audited, idempotent ledger. Forecasts need longitudinal data.                                                                                       |

### Verification record

- Node 22.22.2, npm 11.17.0, Deno 2.9.6 and Python 3.12.14. Python dependencies matched all four pins in research/requirements.txt. Tools were installed or selected per workspace; project dependencies and lockfiles did not change.
- npm ci --no-audit succeeded, followed by the separate npm run security:audit production audit (0 reported vulnerabilities). npm run security:secrets found no high-confidence patterns; npm run contracts:check matched both contract copies.
- npm run typecheck, lint, format:check and test passed. Foundation Vitest ran 4 tests. VITE_DATA_MODE=live npm run build completed with a chunk-size warning for the 764.23 kB minified main JavaScript asset. All four generated JavaScript files were scanned for private AI implementation markers; none matched.
- Deno type-checked and passed 18 offline tests (3 provider, 8 scoring/evidence, 7 worker). The opt-in smoke script type-checked. No live provider request was sent.
- Five Python evaluator tests passed. Two independent runs of the frozen manifest produced byte-identical baselines.csv and errors.csv. The tracked engineering output records Git revision 872b620, the exact evaluator digest and all four package versions. Classification observations: zero.
- Playwright passed both tests against the live-mode local build. The browser download failed in this environment, so npm run test:e2e used the provided external Playwright override with /usr/bin/chromium (156.0.8078.79). The two tests cover the foundation shell and its network boundary. The backend-dependent report and staff-review routes are pending.

### Integration decisions for review

1. Have the backend owner bind real service authorization and AiWorkerDatabasePort, validate consent/media permission on read, and supply an internal Cron invocation. Confirm that a disabled/no-consent report never enters the queue. When the global kill switch is off, invocations return without claiming; reconcile pre-existing pending jobs through the backend.
2. Agree where candidate ranking and priority/hash metadata are materialized. The current completeAiJob cannot carry them; source issue/radius, accuracy, staff aggregates and persisted prompt/algorithm metadata are also missing at this boundary. Use the documented pure helpers in the approved path or review a contract change. Keep one token-fenced completion transaction. A staff-facing location-only item must remain distinguishable from a semantic match.
3. Run T06/T08/T09/T19 on an isolated migrated database with two sessions and fictional villages. Demonstrate expired-token rejection, durable receipts, idempotent completion and preservation of official staff edits. Then verify the actual citizen/staff manual fallback and display.
4. Approve model access, budget and data terms before the explicit smoke. Collect independently labeled, licensed data before estimating model quality, latency or cost. Poor-location handling (>100 m, unknown accuracy, or manual pin), unknown-category treatment and fixed synthetic thresholds are baseline interpretations for review.

**Scope and rollback.** Only the two AI directories, research package and tests/e2e/ai.spec.ts were edited. Shared contracts/configuration, migrations, citizen and admin code were outside this change. No remote database operation, provider inference, deployment, push or merge occurred. To withdraw before integration, leave the commits local. After a reviewed integration, the worker can be disabled with AI_ENABLED and the package commits reverted in reverse order through review. No data migration accompanies this branch.

## Groq provider revision · 30 November 2026

The project owner selected qwen/qwen3.8-27b as the primary classifier. The verified catalog, Free-plan limits, embedding alternatives and compatibility decision are in PROVIDERS.md. The worker README and local .env.example give the active server configuration. Existing historical experiment manifests retain their original provenance.

| Verification           | Outcome                                                                                                                                                                                                                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Edge                   | Deno type-checked and passed 27 offline tests. The opt-in smoke script type-checked. Injected responses covered Groq text/image payloads, refusal and schema validation, rolling and concurrent quota reservations, Retry-After, bounded failover, classifier provenance, missing configuration, and independent partial embeddings. |
| Foundation and browser | Typecheck, lint, format and all 4 Vitest tests passed. The live-mode local build succeeded with its existing chunk-size warning. Both Playwright tests passed using the workspace Chromium override. Four compiled JS assets were checked for both provider hosts, server key names and the private prompt marker.                   |
| Research and integrity | All 5 offline Python evaluator tests passed. Contract copies matched, the high-confidence secret scan passed, and the production dependency audit reported zero vulnerabilities.                                                                                                                                                     |
| Integration limits     | Account-specific free access, live responses and language quality remain unmeasured. No provider inference or database operations were run. Cross-isolate application budgets and scheduling still require the backend-owned adapter; provider-wide rate limits apply independently.                                                 |

P1 voice still lacks an implementation. Groq lists Whisper transcription models separately. An audio integration would require consent, duration and format validation and a Tamil evaluation before activation. [Groq speech to text](https://console.groq.com/docs/speech-to-text)

## Standalone AI continuation · 18 December 2026

Base: published feature/ai commit 543faefe194b63a36f1c713ada9e4859b5bfd5f7.
This was a fresh clone, not the previous Codex workspace. Any old unpushed
work is unverified. Only Package A paths were edited.

- Refined triage-v2 with an impact-based severity rubric, Tamil/mixed-language
  guidance and narrower possible-spam guidance. Provider-suggested GPS
  uncertainty and exact image reuse flags are discarded: those require local
  evidence checks. All remaining flags are advisory. This is a prompt and
  review-policy change, not a measured improvement in model accuracy. The
  backend must persist the active prompt version before integration.
- Expanded the opt-in classification smoke to six fictional text cases.
  Added the standalone multimodal worker check with three fictional inputs,
  synthetic road diagrams, a mock database port, real-provider-capable
  classification and normalized embedding paths, model provenance, missing
  vector detection, and an expected-duplicate/distinct-incident diagnosis.
  No raw vectors or credentials are printed. Existing scores and shared
  contracts are unchanged. Fixtures are engineering inputs, not photographs
  or labeled research data.
- Gemini remains the implemented, explicitly opt-in 768-dimensional text and
  image embedding path. SigLIP 2 is still a candidate, not selected or
  benchmarked here: model weights and the required ML runtime are absent,
  and a production runtime change needs team review. No external provider
  call was made because approved, no-charge credentials and processor
  permissions were not available in the local session.
- P1 voice remains deferred by the P0-first gate. Live embedding and
  classification checks, an approved embedding choice, and Tamil evaluation
  are necessary before claiming the individual module finished. Team
  integration, production and research experiments remain deferred.

### Verification on this workspace

- npm ci succeeded without changing package or lock files. Node 24.24.0
  (outside the spec's pinned Node 22 range), npm 11.21.3, Deno 2.9.6 and
  Python 3.12.16. Python installed NumPy 2.3.5, pandas 2.2.3, Matplotlib
  3.10.8 and scikit-learn 1.8.0, not the research pins.
- npm typecheck, lint, format:check, test (4 tests), contracts:check and
  security:secrets passed. Live-mode build passed with the existing
  large-chunk warning.
- Deno check --no-lock --sloppy-imports --node-modules-dir=manual --config
  supabase/functions/deno.json for ai-worker index.ts, smoke.ts and
  standalone.ts passed. Full Deno test type checking was blocked by the
  environment's npm @types/node resolution; normal registry loading was
  unavailable. With local installed dependencies and --no-check,
  --node-modules-dir=manual, the complete AI/worker runtime suite passed
  31 tests (27 existing, 4 new). No provider requests were sent.
- Python evaluator unit tests: 5 passed using installed, non-pinned versions.
  No research experiment was run.
- Playwright attempted both existing tests with a temporary local Chromium
  override. Both failed before page load because the system Chromium
  launcher references a missing /usr/lib/chromium/chromium executable;
  browser behavior was not verified in this workspace. No tracked
  Playwright config was edited.

No push, merge, deployment or remote database operation. No other package
or project was edited. Pending review: reconcile any earlier local-only
changes, approve real provider access or approve an isolated SigLIP
evaluation environment, then run the documented smoke cases before
production or P1 activation.
