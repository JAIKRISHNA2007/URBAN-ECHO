import copy
import json
import unittest
from pathlib import Path

from evaluate import BASELINES, classification, evaluate_pairs, pair_score, validate


class EvaluationTests(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(
            (Path(__file__).parent / "fixtures/engineering.json").read_text()
        )
        self.reports = validate(self.data)

    def test_split_leakage_and_invalid_pairs(self):
        for key in ("image_family", "incident_id", "issue_id"):
            data = copy.deepcopy(self.data)
            data["reports"][-1][key] = data["reports"][0][key]
            with self.assertRaises(ValueError):
                validate(data)
        for field, value in [("text", 1.1), ("distance_m", -1), ("history", "q2")]:
            data = copy.deepcopy(self.data)
            data["pairs"][0][field] = value
            with self.assertRaises(ValueError):
                validate(data)

    def test_missing_modalities_do_not_vote(self):
        pair = dict(distance_m=0, radius_m=100, text=None, image=None)
        self.assertIsNone(pair_score(pair, BASELINES["full"], False))
        self.assertIsNone(pair_score(pair, BASELINES["text"], False))
        self.assertEqual(pair_score(pair, BASELINES["location"], False), 1)
        pair["text"] = -1
        self.assertAlmostEqual(
            pair_score(pair, BASELINES["full"], True), 0.25 / 0.65 - 0.15
        )

    def test_missing_positive_remains_in_denominator(self):
        rows, errors = evaluate_pairs(self.reports, [], "test", 0.6)
        row = next(r for r in rows if r["group"] == "all")
        self.assertEqual((row["fn"], row["recall_at_5"], row["pool_recall"]), (4, 0, 0))
        self.assertIsNone(row["precision"])
        self.assertEqual(len(errors), 4 * len(BASELINES))

    def test_distance_cap_before_threshold_and_issue_grouped_top_five(self):
        data = copy.deepcopy(self.data)
        q = next(r for r in data["reports"] if r["report_id"] == "q2")
        history = self.reports["h4"]
        for i in range(51):
            rid = "extra" + str(i)
            data["reports"].append(dict(history, report_id=rid, issue_id=rid))
            data["pairs"].append(
                dict(
                    query=q["report_id"],
                    history=rid,
                    distance_m=1,
                    radius_m=100,
                    text=0.99,
                    image=1,
                )
            )
        rows, _ = evaluate_pairs(validate(data), data["pairs"], "test", 0.6)
        row = next(
            r
            for r in rows
            if r["group"] == "language/mixed" and r["baseline"] == "full"
        )
        self.assertEqual(
            (row["pairs"], row["truncated_queries"], row["recall_at_5"]), (50, 1, 0)
        )

    def test_measured_labels_abstention_and_cost(self):
        query = dict(self.reports["q2"])
        self.assertEqual(classification([query])["observed"], 0)
        a = dict(
            query,
            prediction=dict(
                category="roads",
                severity=4,
                status="completed",
                latency_ms=10,
                cost_usd=0,
            ),
        )
        b = dict(
            query,
            prediction=dict(
                category=None, severity=None, status="failed", latency_ms=30
            ),
        )
        m = classification([a, b])
        self.assertAlmostEqual(m["macro_f1"], 2 / 3)
        self.assertEqual(m["severity_mae"], 1)
        self.assertEqual(m["category_coverage"], 0.5)
        self.assertEqual(m["failure_rate"], 0.5)
        self.assertEqual(m["median_ms"], 20)
        self.assertIsNone(m["cost_per_report_usd"])
        self.assertEqual(m["confusion_matrix"]["roads"]["abstained"], 1)


if __name__ == "__main__":
    unittest.main()
