"""Evaluate frozen, de-identified report manifests and a shared candidate pool offline."""

import argparse
import csv
import hashlib
import importlib.metadata
import json
import math
import platform
import subprocess
from collections import Counter, defaultdict
from datetime import UTC, datetime
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from sklearn.metrics import cohen_kappa_score

CATEGORIES = ("roads", "streetlights", "waste", "water_supply", "drainage", "other")
WEIGHTS = {"geo": 0.25, "text": 0.40, "image": 0.35}
BASELINES = {
    "location": ("geo",),
    "text": ("text",),
    "image": ("image",),
    "location_text": ("geo", "text"),
    "full": ("geo", "text", "image"),
}
SEED = 42  # No randomized splits or model inference in this evaluator.


def ratio(n, d):
    return n / d if d else None


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def bounded(value, low, high):
    return type(value) in (float, int) and math.isfinite(value) and low <= value <= high


def validate(data):
    for field in (
        "dataset_kind",
        "consent_license",
        "embedding_model_id",
        "prompt_version",
        "classify_model_id",
    ):
        require(
            isinstance(data.get(field), str) and data[field].strip(), f"missing {field}"
        )
    require(
        data["dataset_kind"] in {"synthetic_engineering", "approved_deidentified"},
        "dataset_kind",
    )
    reports = {}
    splits = {}
    for r in data["reports"]:
        rid = r["report_id"]
        require(rid and rid not in reports, "duplicate or empty report ID")
        require(
            r["role"] in {"history", "query"} and r["split"] in {"validation", "test"},
            "role/split",
        )
        require(r["language"] in {"en", "ta", "mixed", "und"}, "language")
        require(
            r["category"] in CATEGORIES and r["submitted_category"] in CATEGORIES,
            "category",
        )
        require(
            r["severity"] is None
            or type(r["severity"]) is int
            and 1 <= r["severity"] <= 5,
            "severity label",
        )
        require(type(r["text"]) is bool and type(r["image"]) is bool, "modality")
        require(r["incident_id"] and r["issue_id"], "missing incident or system issue")
        require(r["village_id"], "missing pseudonymous village")
        require(not r["image"] or r.get("image_family"), "missing image leakage group")
        for key in ("incident_id", "issue_id", "image_family"):
            value = r.get(key)
            if value:
                require(
                    splits.setdefault((key, value), r["split"]) == r["split"],
                    f"{key} leakage",
                )
        pred = r.get("prediction")
        if pred is not None:
            require(pred["category"] in (*CATEGORIES, None), "predicted category")
            sev = pred["severity"]
            require(
                sev is None or type(sev) is int and 1 <= sev <= 5, "predicted severity"
            )
            require(pred["status"] in {"completed", "failed", "disabled"}, "status")
            if pred["status"] != "completed":
                require(
                    pred["category"] is None and sev is None,
                    "failed prediction has labels",
                )
            for name in ("latency_ms", "cost_usd"):
                require(
                    pred.get(name) is None or bounded(pred[name], 0, float("inf")), name
                )
        reports[rid] = r

    seen = set()
    radii = {}
    for pair in data["pairs"]:
        q, h = reports[pair["query"]], reports[pair["history"]]
        require(
            q["role"] == "query"
            and h["role"] == "history"
            and q["split"] == h["split"]
            and q["village_id"] == h["village_id"],
            "invalid pool",
        )
        require(q["issue_id"] != h["issue_id"], "query's own issue in pool")
        key = (pair["query"], pair["history"])
        require(key not in seen, "duplicate pair")
        seen.add(key)
        require(
            bounded(pair["radius_m"], 100, 200)
            and bounded(pair["distance_m"], 0, pair["radius_m"]),
            "distance",
        )
        require(
            radii.setdefault(pair["query"], pair["radius_m"]) == pair["radius_m"],
            "mixed search radius",
        )
        for modality in ("text", "image"):
            sim = pair[modality]
            if sim is not None:
                require(
                    q[modality] and h[modality] and bounded(sim, -1, 1),
                    "invalid cosine or absent modality",
                )
    return reports


def pair_score(pair, baselines, conflict):
    signals = {
        "geo": 1 - pair["distance_m"] / pair["radius_m"],
        **{
            m: max(0, pair[m]) if pair[m] is not None else None
            for m in ("text", "image")
        },
    }
    available = [m for m in baselines if signals[m] is not None]
    # Geo-only evidence is a staff neighbor in production. Measure it separately as a baseline.
    if not available or available == ["geo"] and len(baselines) > 1:
        return None
    score = sum(WEIGHTS[m] * signals[m] for m in available) / sum(
        WEIGHTS[m] for m in available
    )
    return max(0, score - (0.15 if conflict and baselines == BASELINES["full"] else 0))


def evaluate_pairs(reports, pairs, split, threshold):
    queries = [
        r for r in reports.values() if r["role"] == "query" and r["split"] == split
    ]
    history = [
        r for r in reports.values() if r["role"] == "history" and r["split"] == split
    ]
    require(queries and history, "empty evaluation split")
    pool = defaultdict(list)
    for pair in pairs:
        pool[pair["query"]].append(pair)
    rows, errors = [], []
    for baseline, modalities in BASELINES.items():
        groups = defaultdict(Counter)
        for q in queries:
            truth = {
                h["report_id"]
                for h in history
                if h["incident_id"] == q["incident_id"]
                and h["village_id"] == q["village_id"]
                and h["issue_id"] != q["issue_id"]
            }
            truth_issues = {reports[r]["issue_id"] for r in truth}
            ranked = sorted(
                pool[q["report_id"]], key=lambda p: (p["distance_m"], p["history"])
            )
            eligible = ranked[:50]
            c = Counter(
                queries=1,
                pairs=len(eligible),
                eligible_truth=len(truth),
                truncated=int(len(ranked) > 50),
            )
            c["retrieved_truth"] = sum(p["history"] in truth for p in eligible)
            c["fn"] = len(truth) - c["retrieved_truth"]
            found, scored = set(), []
            for p in eligible:
                h = reports[p["history"]]
                conflict = q["submitted_category"] != h[
                    "submitted_category"
                ] and "other" not in (q["submitted_category"], h["submitted_category"])
                score = pair_score(p, modalities, conflict)
                positive = p["history"] in truth
                accepted = score is not None and score >= threshold
                c["scored"] += int(score is not None)
                c[
                    "tp"
                    if accepted and positive
                    else "fp"
                    if accepted
                    else "fn"
                    if positive
                    else "tn"
                ] += 1
                if accepted:
                    scored.append((score, p["distance_m"], p["history"], h["issue_id"]))
                    if positive:
                        found.add(p["history"])
                    else:
                        errors.append(
                            (baseline, q["report_id"], p["history"], "false_suggestion")
                        )
            for missed in sorted(truth - found):
                errors.append((baseline, q["report_id"], missed, "missed_duplicate"))
            best = {}
            for _, _, _, issue in sorted(
                scored, key=lambda item: (-item[0], item[1], item[2])
            ):
                best.setdefault(issue, None)
            c["top5_hits"] = len(truth_issues.intersection(list(best)[:5]))
            c["relevant_issues"] = len(truth_issues)
            modality = (
                "both"
                if q["text"] and q["image"]
                else "text"
                if q["text"]
                else "image"
                if q["image"]
                else "none"
            )
            for group in ("all", "language/" + q["language"], "modality/" + modality):
                groups[group].update(c)
        for group, c in groups.items():
            tp, fp, fn = c["tp"], c["fp"], c["fn"]
            rows.append(
                dict(
                    baseline=baseline,
                    group=group,
                    queries=c["queries"],
                    pairs=c["pairs"],
                    tp=tp,
                    fp=fp,
                    fn=fn,
                    tn=c["tn"],
                    precision=ratio(tp, tp + fp),
                    recall=ratio(tp, tp + fn),
                    f1=ratio(2 * tp, 2 * tp + fp + fn),
                    pool_recall=ratio(c["retrieved_truth"], c["eligible_truth"]),
                    recall_at_5=ratio(c["top5_hits"], c["relevant_issues"]),
                    score_coverage=ratio(c["scored"], c["pairs"]),
                    truncated_queries=c["truncated"],
                )
            )
    return rows, errors


def classification(queries):
    """An absent prediction record is unmeasured; failed or abstaining records are explicit."""
    predictions = [
        (q, q["prediction"]) for q in queries if q.get("prediction") is not None
    ]
    if not predictions:
        return {"queries": len(queries), "observed": 0}
    confusion = {c: Counter() for c in CATEGORIES}
    severity = []
    for q, p in predictions:
        confusion[q["category"]][p["category"] or "abstained"] += 1
        if p["severity"] is not None and q["severity"] is not None:
            severity.append((q["severity"], p["severity"]))
    per_class = {}
    for c in CATEGORIES:
        tp, actual = confusion[c][c], sum(confusion[c].values())
        predicted = sum(row[c] for row in confusion.values())
        per_class[c] = dict(
            support=actual,
            precision=ratio(tp, predicted),
            recall=ratio(tp, actual),
            f1=ratio(2 * tp, predicted + actual),
        )
    kapp = None
    if severity:
        actual, pred = zip(*severity)
        if len(set(actual) | set(pred)) > 1:
            kapp = float(
                cohen_kappa_score(
                    actual, pred, labels=[1, 2, 3, 4, 5], weights="quadratic"
                )
            )
    costs = [p.get("cost_usd") for _, p in predictions]
    times = [p["latency_ms"] for _, p in predictions if p.get("latency_ms") is not None]
    return dict(
        queries=len(queries),
        observed=len(predictions),
        per_category=per_class,
        confusion_matrix=confusion,
        macro_f1=float(np.mean([v["f1"] for v in per_class.values() if v["support"]])),
        severity_pairs=len(severity),
        severity_mae=float(np.mean([abs(a - b) for a, b in severity]))
        if severity
        else None,
        severity_quadratic_kappa=kapp,
        category_coverage=ratio(
            sum(p["category"] is not None for _, p in predictions), len(queries)
        ),
        failed=sum(p["status"] == "failed" for _, p in predictions),
        disabled=sum(p["status"] == "disabled" for _, p in predictions),
        failure_rate=ratio(
            sum(p["status"] == "failed" for _, p in predictions), len(predictions)
        ),
        measured_latencies=len(times),
        median_ms=float(np.median(times)) if times else None,
        p95_ms=float(np.percentile(times, 95)) if times else None,
        cost_per_report_usd=float(np.mean(costs))
        if len(costs) == len(queries) and all(c is not None for c in costs)
        else None,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("config", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    data = json.loads(args.dataset.read_text())
    config = json.loads(args.config.read_text())
    require(
        config["dataset_sha256"] == digest(args.dataset),
        "frozen dataset checksum mismatch",
    )
    require(bounded(config["threshold"], 0, 1), "threshold")
    reports = validate(data)
    split = config["split"]
    rows, errors = evaluate_pairs(reports, data["pairs"], split, config["threshold"])
    queries = [
        q for q in reports.values() if q["role"] == "query" and q["split"] == split
    ]
    metrics = classification(queries)
    args.output.mkdir(parents=True, exist_ok=False)
    for name, header, values in [
        ("baselines", rows[0].keys(), [r.values() for r in rows]),
        ("errors", ["baseline", "query", "history", "error"], errors),
    ]:
        with (args.output / (name + ".csv")).open("w", newline="") as out:
            writer = csv.writer(out, lineterminator="\n")
            writer.writerow(header)
            writer.writerows(values)
    all_rows = [r for r in rows if r["group"] == "all"]
    fig, ax = plt.subplots(figsize=(7, 3.5), layout="constrained")
    ax.barh(
        [r["baseline"] for r in all_rows],
        [np.nan if r["f1"] is None else r["f1"] for r in all_rows],
    )
    ax.set(
        xlim=(0, 1),
        xlabel="Pair-level F1",
        title=data["dataset_kind"].replace("_", " ").title() + " | " + split,
    )
    fig.savefig(args.output / "baselines.png", dpi=150)
    plt.close(fig)
    root = Path(__file__).resolve().parent
    revision = (
        subprocess.run(
            ["git", "rev-parse", "HEAD"], cwd=root, capture_output=True, text=True
        ).stdout.strip()
        or None
    )
    manifest = dict(
        dataset_kind=data["dataset_kind"],
        recorded_utc=datetime.now(UTC).isoformat(),
        git_head=revision,
        evaluator_sha256=digest(Path(__file__)),
        config_sha256=digest(args.config),
        config=config,
        seed=SEED,
        weights=WEIGHTS,
        algorithm_version="hybrid-v1",
        prompt_version=data["prompt_version"],
        embedding_model_id=data["embedding_model_id"],
        classify_model_id=data["classify_model_id"],
        python=platform.python_version(),
        versions={
            p: importlib.metadata.version(p)
            for p in ("numpy", "scikit-learn", "matplotlib", "pandas")
        },
        reports=len(reports),
        incidents=len({r["incident_id"] for r in reports.values()}),
        split_category_counts=dict(Counter(q["category"] for q in queries)),
        classification=metrics,
    )
    (args.output / "run.json").write_text(
        json.dumps(manifest, indent=2, allow_nan=False) + "\n"
    )


if __name__ == "__main__":
    main()
