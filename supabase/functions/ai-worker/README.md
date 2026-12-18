# Private worker integration

The worker exposes a TypeScript handler factory for a single private scheduled invocation. It currently has no listening endpoint. The composition step needs Jeevesh's verified internal authorization callback, real AiWorkerDatabasePort and quota-controlled schedule. At integration, use Deno.serve(configuredWorker(database, authorizeInternal)). The worker reads the model settings and key from the Edge environment only after an authorized, enabled invocation obtains a claim. Enable only when AI_ENABLED equals true and approved service quotas are in place. The HTTP body carries no target ID or credentials. A recorded job failure returns 204. Infrastructure failures, commit uncertainty and known exhausted classifier capacity before claim return 503. Monitor job state for provider failures.

## Private server configuration

The package decision of 30 November 2026 selects Groq for F03 category, severity, explanation and review flags. The original Gemini-specific LLM choice in PROJECT_SPEC.md sections 2 and 8 is superseded for Package A. Shared schemas, staff review, consent and lease rules still apply. The repository implements one LLM workflow, triage. P1 voice transcription remains an unimplemented API contract. Qwen's documented inputs are text and images.

Use the worker-local .env.example for settings. Set GROQ_API_KEY in the server's secret environment and enable AI_ENABLED=true only for a consented, authorized integration. A confirmed Free-plan organization is needed for cost-free operation. Application quotas cannot determine which plan owns a key. Do not place server credentials in the Vite environment.

| Setting                   | Default          | Effect                                                                                                                                                                                                         |
| ------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI_ENABLED                | false            | Exact true enables authorized invocations.                                                                                                                                                                     |
| GROQ_API_KEY              | empty            | Credential for Groq chat completions.                                                                                                                                                                          |
| GROQ_CLASSIFY_MODEL       | qwen/qwen3.8-27b | Only the reviewed model ID is accepted. It is a preview model; verify access again before deployment.                                                                                                          |
| GROQ_MAX_REQUESTS_PER_DAY | 1000             | Integer 1–1000 per warm handler in a rolling 24-hour window. Restart the worker after changing budgets.                                                                                                        |
| AI_LLM_FALLBACK           | none             | Set gemini to allow a second processor for missing Groq credentials, quota, timeout or temporary service failure. Requires GEMINI_API_KEY and GEMINI_CLASSIFY_MODEL set to an approved accessible Flash model. |
| AI_EMBEDDING_PROVIDER     | none             | Set gemini and provide GEMINI_API_KEY for separate text/image embeddings. GEMINI_EMBED_MODEL defaults to gemini-embedding-2. Classification fallback and embeddings are independent switches.                  |

The model card confirms vision and text, and the strict structured-output matrix includes Qwen 3.8. Only the redacted description and sanitized first image enter the request. Groq receives inline image bytes, a bounded output request and no tools. Both providers pass through local validation. A malformed JSON answer can be retried once on the same provider. An authorized failover uses the same second-call allowance. Permanent HTTP rejections, refusals and invalid schema values go to manual review. Completion records the actual classifier ID. Explicit fallback or embedding use requires consent covering Google as an additional processor. [Groq model card](https://console.groq.com/docs/model/qwen/qwen3.8-27b) · [Vision](https://console.groq.com/docs/vision) · [Structured outputs](https://console.groq.com/docs/structured-outputs)

Groq publishes Free-plan limits of 30 requests/minute, 1,000/day, 8,000 tokens/minute and 200,000/day for this model. The worker enforces rolling local reservations shared by concurrent jobs, counting failures and retries. Token reservations use a conservative estimate from prompt/schema/text bytes, a template allowance, up to 2,048 image tokens and 512 completion tokens. An HTTP 429 puts that provider on cooldown for Retry-After or 60 seconds if unspecified. Optional Gemini calls share a separate local application cap of 10 requests/minute and 100/day. Cold starts reset this memory and other isolates or applications have independent counters. Organization-wide quotas are enforced by the providers; a durable application-wide budget needs the backend scheduler/adapter. Keep both processor accounts on verified no-charge plans when enabled. [Free-plan limits and response headers](https://console.groq.com/docs/rate-limits)

Without an embedding provider, both vectors and embedding_model_id are null. A provider error for one modality leaves that vector null and logs only the modality and stable error code. Available vectors keep their original 768-dimensional Gemini model ID. A location-only neighbor requires staff review. See the embedding options in research/PROVIDERS.md.

## Offline verification

Run from the repository root with Deno 2:

```sh
deno test --no-lock --sloppy-imports --config supabase/functions/deno.json supabase/functions/_shared/ai supabase/functions/ai-worker
```

The shared contract uses extensionless relative type imports, so local Deno type checking needs --sloppy-imports. Verify bundling with the actual Edge runtime before staging.

## Backend handoff

- report_create owns the durable receipt and creates a job only for enabled, consented reports. getAiInput must recheck current processing permission and restrict itself to redacted text and the first sanitized, policy-cleared image. A valid file signature alone cannot establish redaction. Remove or withhold names, contact, sensitive landmarks, GPS/EXIF, faces and plates. No raw fallback. If no evidence survives, return null modalities for manual review.
- claimAiJob owns atomic SKIP LOCKED, lease, claim token and one-based attempt number. Schedule at most three attempts with bounded backoff. Bound invocations across the deployment. One processing attempt makes at most two classification calls (including a retry or configured failover) and one embedding call per original modality. Each call times out after 10 s. Set lease/runtime to cover the entire processing and DB budget.
- completeAiJob and failAiJob must fence by current token and lease. Make completion idempotent and atomic. A lost completion response is left to the DB lease protocol. Preserve staff category, official priority, workflow version, decisions and report receipt. Final failure leaves manual processing available.
- The frozen completion port accepts only classification, vectors, model IDs and latency. Agree how to persist the active prompt version (currently triage-v2), hybrid-v1, reuse flags, match reasons/suggestion levels, and the priority components before scheduling. Either the backend transaction computes the specified derivatives or approve a revised port. A second non-atomic candidate write would introduce a race.
- Supply the actual query radius, GPS quality, source issue and truncation information to ranking. Apply geography/90-day/status/village/self filters before fetching the 50 nearest. Revalidate targets at write. When a query already returns exactly 50 rows, the local ranking helper cannot determine whether the SQL query truncated. Preserve staff decisions when upserting.
- Use distinct active supporters excluding existing reporters, unique reporters and server-calculated age. Recompute on vote, merge, verified severity and age changes. Compare media SHA-256 across eligible distinct issues, route reuse/spam for human review. Server rate limiting, membership, integrity and notifications stay with the backend.

## Optional live smoke

The standalone smoke.ts uses the same classifier selection as the worker and sends one fictional text-only report selected from english, tamil, mixed, unclear, promotion or hazard (default english). It prints the actual returned classification and prompt version. Pass the case name after --approved-live-smoke. It requires --approved-live-smoke and AI_ENABLED=true. For a Groq-only test grant Deno network access only to api.groq.com and read access to the configuration variables named above, using --allow-env with explicit names. Keep AI_LLM_FALLBACK=none and AI_EMBEDDING_PROVIDER=none. Run only after the operator confirms account access, consent and zero-cost billing. Local test suites use injected transports and need no provider key. The live smoke was not run for this change.

## Standalone multimodal engineering check

standalone.ts exercises the real worker against an in-memory database port with
three explicitly fictional reports and tiny synthetic road diagrams. The
source and first neighbor represent one incident; the second neighbor is a
distinct incident. The run reports observed classifier/embedding IDs, vector
dimensions, flags, latency, failures and hybrid ranking without dumping
vectors. It is not an accuracy study. A failed or absent embedding is recorded
as such and causes a non-zero exit.

Only after confirming both processor accounts are authorized and no-charge,
set AI_ENABLED=true, AI_EMBEDDING_PROVIDER=gemini, GROQ_API_KEY and
GEMINI_API_KEY privately. Keep AI_LLM_FALLBACK=none. From the repo root:

```sh
deno run --no-lock --sloppy-imports --config supabase/functions/deno.json --allow-net=api.groq.com,generativelanguage.googleapis.com --allow-env=AI_ENABLED,AI_EMBEDDING_PROVIDER,AI_LLM_FALLBACK,GROQ_API_KEY,GROQ_CLASSIFY_MODEL,GROQ_MAX_REQUESTS_PER_DAY,GEMINI_API_KEY,GEMINI_EMBED_MODEL --allow-read=supabase/functions/ai-worker/fixtures supabase/functions/ai-worker/standalone.ts --approved-live-smoke
```

The three fictional cases are paced 65 seconds apart to avoid exhausting the
local classifier token window. Do not enable this mode without verified
account access and approval. This is not a deployed worker or a real database
integration.
