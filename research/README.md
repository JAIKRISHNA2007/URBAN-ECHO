# AI evaluation and paper materials

**Research question.** In an approved Tamil/English village reporting dataset, does adding separate image and text similarities to a geographic candidate search improve duplicate retrieval, and under which missing-input conditions does it fail?

The repository contains an offline evaluator and a synthetic engineering fixture. No resident data, participant study, Gemini predictions, model accuracy, processing cost or field outcomes were collected. The fixture's observed counts test the evaluation code. They cannot establish the value of adding a modality or the quality of a language model.

## Reproduce the engineering run

Use Python 3.12 and the pinned requirements in an isolated environment. From the repository root:

```sh
python3.12 -m venv research/.venv
research/.venv/bin/python -m pip install -r research/requirements.txt
PYTHONDONTWRITEBYTECODE=1 research/.venv/bin/python -m unittest discover -s research -v
research/.venv/bin/python research/evaluate.py research/fixtures/engineering.json research/fixtures/engineering-config.json research/outputs/private/smoke-01
```

Each run requires a new output directory. The evaluator checks the exact dataset checksum against the frozen configuration and writes baseline and error CSVs, a labeled chart and run.json. The manifest includes the UTC run time, source revision and script hash, model/prompt/algorithm identifiers, package versions, threshold, weights, seed and sample counts. Repeated runs should produce identical metric/error CSVs. No network or provider credentials are needed after package installation.

## Labeling and split protocol for an approved study

1. Obtain permission for collection, retention, labeling and any external processing separately. Record consent/license per source cohort. Keep the approval record, raw media, sensitive free text and exact coordinates outside Git. Use ignored private input/output paths. Exclude material whose authorization cannot be established.
2. Define a fixed historical snapshot and later query reports within each village and evaluation period. Record pseudonymous report and system issue IDs separately from the ground-truth incident ID. Preserve all labeled historical positives, including those outside the retrieval window. Keep a private adjudication sheet with two independent incident/category/severity judgments, disagreement reasons and reconciled labels. Severity uses the observable 1–5 rubric in section 8. Leave unrateable severity empty. Report agreement before reconciliation and sample counts for each metric.
3. Include nearby distinct cases, legitimate image reuse, different views, English, Tamil, mixed descriptions, photo-only reports, and poor or manual locations. Aim for at least 100 distinct incidents if approved and feasible. Record actual counts by category, modality and language. Group each incident, system issue and identical/near-identical image family into one split. Inspect near-image families during de-identification; hashes alone cannot identify all near-duplicates. Prefer disjoint villages/time periods when data permits.
4. Freeze all split assignments before tuning. Select weights/thresholds on validation data and freeze the config plus dataset digest. Evaluate the held-out split once. Use the same admissible candidate pool, cutoff, model version and truth universe for all five baselines. Freeze query radius from the source accuracy, and capture truncation upstream if the adapter already caps rows. Report the effect of thresholds and category penalty separately if making attribution claims.

## Input format and metric definitions

fixtures/engineering.json is a minimal complete example. Each report has a query/history role, split, village, incident and system issue IDs, language, submitted and reference category, optional reference severity, available modalities and image family when present. Coarse distance and effective radius are on pair rows. For live research, export only compatible-model raw cosine values from authorized, de-identified data. An absent modality has a null similarity. Each history snapshot must precede all queries it serves. Use separate runs for separate snapshots. The caller supplies the same-village, time/status-filtered spatial pool; the evaluator checks village, distance/radius, split, duplicate pairs and group leakage.

| Measure                                         | Denominator or rule                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Candidate-pool recall                           | Retrieved known duplicate report pairs / all known duplicate pairs in the fixed same-village truth universe, before scoring. Cap at the 50 nearest reports.                                                                                                                                                                                          |
| Pair precision, recall, F1 and confusion counts | At the frozen threshold. Count missed out-of-pool positives as false negatives. Negatives are the retrieved candidates. Report FP as false suggestions; only a staff action can produce a real merge.                                                                                                                                                |
| Recall@5                                        | Rank threshold-passing suggestions by score, distance and report ID. Keep the best per system issue. Across queries count relevant issue hits in the first five / total relevant historical issues.                                                                                                                                                  |
| Baselines and coverage                          | Location, text, image, location + text and full use the same pool. Clamp negative cosine to zero. Renormalize available weights, apply the section 8 conflict penalty to full. A multimodal baseline without semantic evidence abstains. The separate location-only comparator can score a neighbor. Score coverage counts pairs with usable scores. |
| Category and severity                           | Supply optional prediction objects with status, nullable category/severity and optional measured latency/cost. Category confusion includes abstentions. Macro-F1 averages classes with reference support among observed records. Severity uses paired, rateable labels only for MAE and quadratic weighted kappa.                                    |
| Operational measures                            | Report observed and total queries, failures, disabled cases, category coverage, median/p95 latency and cost per report only when logged. Missing telemetry stays unmeasured.                                                                                                                                                                         |
| Subgroups and uncertainty                       | Baseline CSV includes denominators by query language and modality. For a sufficiently large independent sample, estimate uncertainty by resampling whole incidents and examine errors by category and location quality. The engineering sample is too small for confidence intervals or comparative inference.                                       |

## Engineering fixture and interpretation

The 11 fictional report records represent six authored incidents across disjoint validation and test splits. There are four test queries and eight supplied test candidate pairs. Inputs include author-selected cosine values, a photo-only report with a reused image, a code-mixed example, nearby distinct road issues and a known duplicate outside the candidate pool. No model produced these scores or labels.

At the fixed 0.60 threshold the full fixture run yields three true suggestions, two false suggestions, one missed duplicate and three true negatives. Pool recall and issue recall@5 are both 3/4. The reused image produces a false suggestion and the absent pipe candidate remains a miss for every baseline. The diagnostics demonstrate why the staff decision and retrieval denominator matter. The run manifest and baseline CSV in outputs/engineering record the complete controlled result. Classification, severity agreement, latency, cost, real-world precision and Tamil performance are unmeasured.

## Related work and paper status

CleanCity describes civic complaint duplicate detection using spatial and textual similarity. A paper should compare against that simpler combination and quantify the incremental effect of imagery under controlled splits. [CleanCity, IEEE](https://ieeexplore.ieee.org/abstract/document/11731971)

Research on 311 resident reporting uses duplicate-report timing to study spatial disparities in reporting. The observed density and support in a civic platform reflect participation as well as underlying incidents. An evaluation of matching cannot establish that repairs accelerated or that all households were represented. [Quantifying spatial under-reporting disparities in resident crowdsourcing](https://doi.org/10.1038/s43588-023-00572-6)

The methods and engineering verification are ready to review. The empirical results section, agreement analysis, representative error examples and field-study discussion require approved data and independent annotation. P2 forecasting requires a separate time-series study.
