# Private worker integration

The worker exposes a TypeScript handler factory for a single private scheduled invocation. It currently has no listening endpoint. The composition step needs Jeevesh's verified internal authorization callback, real AiWorkerDatabasePort and quota-controlled schedule. At integration, use Deno.serve(configuredWorker(database, authorizeInternal)). The worker reads the model settings and key from the Edge environment only after an authorized, enabled invocation obtains a claim. Enable only when AI_ENABLED equals true and approved service quotas are in place. The HTTP body carries no target ID or credentials. A failed job recorded successfully returns 204; infrastructure/commit uncertainty returns 503. Monitor job state for provider failures.

Run offline from the repository root with Deno 2:

```sh
deno test --no-lock --sloppy-imports --config supabase/functions/deno.json supabase/functions/_shared/ai supabase/functions/ai-worker
```

The shared contract uses extensionless relative type imports, so local Deno type checking needs --sloppy-imports. Verify bundling with the actual Edge runtime before staging.

## Backend handoff

- report_create owns the durable receipt and creates a job only for enabled, consented reports. getAiInput must recheck current processing permission and restrict itself to redacted text and the first sanitized, policy-cleared image. A valid file signature alone cannot establish redaction. Remove or withhold names, contact, sensitive landmarks, GPS/EXIF, faces and plates. No raw fallback. If no evidence survives, return null modalities for manual review.
- claimAiJob owns atomic SKIP LOCKED, lease, claim token and one-based attempt number. Schedule at most three attempts with bounded backoff. Bound invocations across the deployment. One processing attempt makes at most two classification calls (the second only for malformed JSON) and one embedding call per original modality. Each call times out after 10 s. Set lease/runtime to cover the entire processing and DB budget.
- completeAiJob and failAiJob must fence by current token and lease. Make completion idempotent and atomic. A lost completion response is left to the DB lease protocol. Preserve staff category, official priority, workflow version, decisions and report receipt. Final failure leaves manual processing available.
- The frozen completion port accepts only classification, vectors, model IDs and latency. Agree how to persist triage-v1, hybrid-v1, reuse flags, match reasons/suggestion levels, and the priority components before scheduling. Either the backend transaction computes the specified derivatives or approve a revised port. A second non-atomic candidate write would introduce a race.
- Supply the actual query radius, GPS quality, source issue and truncation information to ranking. Apply geography/90-day/status/village/self filters before fetching the 50 nearest. Revalidate targets at write. When a query already returns exactly 50 rows, the local ranking helper cannot determine whether the SQL query truncated. Preserve staff decisions when upserting.
- Use distinct active supporters excluding existing reporters, unique reporters and server-calculated age. Recompute on vote, merge, verified severity and age changes. Compare media SHA-256 across eligible distinct issues, route reuse/spam for human review. Server rate limiting, membership, integrity and notifications stay with the backend.

## Optional live smoke

The standalone smoke.ts requires --approved-live-smoke, AI_ENABLED=true, explicit Deno environment permissions for the three Gemini variables and AI_ENABLED, and network permission for generativelanguage.googleapis.com. It sends one fictional English sentence to classification and text embedding. It does not claim image support, language quality or production quotas. Use only after approval for the account and any costs. Ordinary tests inject an offline transport and require no key.

Google REST references checked for generateContent, schema constraints and embedContent. Account access and provider processing terms remain pilot gates. [Generation](https://ai.google.dev/api/generate-content) · [Embeddings](https://ai.google.dev/gemini-api/docs/embeddings) · [Pricing](https://ai.google.dev/gemini-api/docs/pricing) · [Supabase scheduling](https://supabase.com/docs/guides/functions/schedule-functions)
