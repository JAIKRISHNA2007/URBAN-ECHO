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
