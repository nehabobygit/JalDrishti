import csv
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from analytics.score_blind_evaluation import (
    check_external_truth_path,
    evaluate_blind_bundle,
    load_and_verify_predictions,
    load_truth_csv,
    score_prediction_cohort,
)


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class TestOfflineBlindEvaluation(unittest.TestCase):
    def _write_fixture_bundle(self, tmp: Path, preds, truth_rows, bundle_id="citywide-200ccc4e9834"):
        pred_path = tmp / "frozen_predictions.json"
        pred_path.write_text(json.dumps(preds), encoding="utf-8")

        manifest = {
            "bundle_id": bundle_id,
            "blind_dataset_id": "synthetic-fixture",
            "git_commit_hash": "0000000",
            "sampling_interval_seconds": 300,
            "output_files": {"frozen_predictions_json": "frozen_predictions.json"},
            "output_hashes": {"frozen_predictions_json": _sha256(pred_path)},
        }
        man_path = tmp / "prediction_manifest.json"
        man_path.write_text(json.dumps(manifest), encoding="utf-8")

        truth_path = tmp / "truth.csv"
        with truth_path.open("w", encoding="utf-8", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=list(truth_rows[0].keys()))
            writer.writeheader()
            writer.writerows(truth_rows)
        return pred_path, man_path, truth_path

    def test_confusion_matrix_timing_volume_jaccard_and_outage_metrics(self):
        preds = [
            {
                "run": "r_tp_in",
                "predicted_status": "Suspected leak",
                "predicted_is_leak": True,
                "predicted_scenario": "leak",
                "predicted_zone": "S",
                "predicted_alternative_zone": "N",
                "predicted_junction": "BLR-S-J4",
                "first_detection_step": 6,
                "estimated_onset_step": 4,
                "estimated_duration_seconds": 1500,
                "estimated_loss_litres": 260.0,
                "affected_junctions": "J1|J2",
                "affected_node_count": 2,
                "predicted_failed_sensor": "BLR-S-P2",
                "localisation_state": "Probable zone",
                "priority_score": 60.0,
            },
            {
                "run": "r_tp_rec_ambig",
                "predicted_status": "Review needed",
                "predicted_is_leak": True,
                "predicted_scenario": "leak",
                "predicted_zone": "CTR",
                "predicted_alternative_zone": "W",
                "predicted_junction": "BLR-CTR-J2",
                "first_detection_step": 8,
                "estimated_onset_step": 6,
                "estimated_duration_seconds": 900,
                "estimated_loss_litres": 190.0,
                "affected_junctions": "",
                "affected_node_count": 0,
                "predicted_failed_sensor": None,
                "localisation_state": "Ambiguous location",
                "priority_score": 45.0,
            },
            {
                "run": "r_fn_missed",
                "predicted_status": "Normal",
                "predicted_is_leak": False,
                "predicted_scenario": "normal",
                "predicted_zone": None,
                "estimated_loss_litres": None,
                "affected_junctions": None,
                "affected_node_count": None,
                "predicted_failed_sensor": None,
            },
            {
                "run": "r_tn_ctrl",
                "predicted_status": "Normal",
                "predicted_is_leak": False,
                "predicted_scenario": "normal",
                "predicted_zone": None,
                "estimated_loss_litres": None,
                "affected_junctions": None,
                "affected_node_count": None,
                "predicted_failed_sensor": None,
            },
        ]
        truth = [
            {
                "run": "r_tp_in",
                "actual_scenario": "sudden",
                "is_leak": "true",
                "actual_zone": "S",
                "actual_junction": "BLR-S-J4",
                "leak_onset_step": "4",
                "leak_stop_step_exclusive": "9",
                "leak_duration_seconds": "1500",
                "peak_solver_leak_lps": "0.18",
                "mean_solver_leak_lps_when_scheduled": "0.1667",
                "solver_leak_volume_l": "250.0",
                "affected_junctions": "J2|J3",
                "failed_sensor": "BLR-S-P2",
                "failure_start_step": "4",
                "failure_duration_seconds": "900",
            },
            {
                "run": "r_tp_rec_ambig",
                "actual_scenario": "sudden",
                "is_leak": "true",
                "actual_zone": "W",
                "actual_junction": "BLR-W-J2",
                "leak_onset_step": "6",
                "leak_stop_step_exclusive": "10",
                "leak_duration_seconds": "1200",
                "peak_solver_leak_lps": "0.17",
                "mean_solver_leak_lps_when_scheduled": "0.175",
                "solver_leak_volume_l": "210.0",
                "affected_junctions": "",
                "failed_sensor": "",
                "failure_start_step": "",
                "failure_duration_seconds": "0",
            },
            {
                "run": "r_fn_missed",
                "actual_scenario": "gradual",
                "is_leak": "true",
                "actual_zone": "NE",
                "actual_junction": "BLR-NE-J2",
                "leak_onset_step": "5",
                "leak_stop_step_exclusive": "10",
                "leak_duration_seconds": "1500",
                "peak_solver_leak_lps": "0.03",
                "mean_solver_leak_lps_when_scheduled": "0.024",
                "solver_leak_volume_l": "36.0",
                "affected_junctions": "",
                "failed_sensor": "",
                "failure_start_step": "",
                "failure_duration_seconds": "0",
            },
            {
                "run": "r_tn_ctrl",
                "actual_scenario": "normal",
                "is_leak": "false",
                "actual_zone": "citywide",
                "actual_junction": "",
                "leak_onset_step": "",
                "leak_stop_step_exclusive": "",
                "leak_duration_seconds": "0",
                "peak_solver_leak_lps": "0.0",
                "mean_solver_leak_lps_when_scheduled": "0.0",
                "solver_leak_volume_l": "0.0",
                "affected_junctions": "",
                "failed_sensor": "",
                "failure_start_step": "",
                "failure_duration_seconds": "0",
            },
        ]

        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            pred_path, man_path, truth_path = self._write_fixture_bundle(tmp, preds, truth)
            out_dir = tmp / "out"
            report = evaluate_blind_bundle(pred_path, man_path, truth_path, out_dir, "citywide-200ccc4e9834")

            m = report["combined_detector"]
            self.assertEqual(m["confusion_matrix"], {"tp": 2, "tn": 1, "fp": 0, "fn": 1})
            self.assertEqual(m["binary_metrics"]["accuracy"], 0.75)
            self.assertEqual(m["binary_metrics"]["precision"], 1.0)
            self.assertEqual(m["binary_metrics"]["recall"], 0.6667)
            self.assertEqual(m["binary_metrics"]["false_positive_rate"], 0.0)
            self.assertEqual(m["localisation_metrics"]["conditional_zone_accuracy"], 0.5)
            self.assertEqual(m["localisation_metrics"]["top2_zone_accuracy"], 1.0)
            self.assertEqual(m["localisation_metrics"]["end_to_end_zone_recall"], 0.3333)
            # Delays: r_tp_in=(6-4)*5=10 min, r_tp_rec=(8-6)*5=10 min; missed r_fn NOT 0
            self.assertEqual(m["timing_metrics"]["in_window_detected_count"], 2)
            self.assertEqual(m["timing_metrics"]["missed_events_count"], 1)
            self.assertEqual(m["timing_metrics"]["median_detection_delay_min"], 10.0)
            # Volumes: det errors |260-250|=10, |190-210|=20 -> MAE=15; e2e adds |0-36|=36 -> mean=66/3=22.0
            self.assertEqual(m["water_loss_metrics"]["detected_volume_mae_l"], 15.0)
            self.assertEqual(m["water_loss_metrics"]["end_to_end_leak_volume_mae_l"], 22.0)
            # Jaccard: non-empty {J1,J2} vs {J2,J3} = 1/3 = 0.3333; empty-empty counted separately
            self.assertEqual(m["network_impact_and_priority"]["both_empty_junction_sets_count"], 1)
            self.assertEqual(m["network_impact_and_priority"]["non_empty_jaccard_mean"], 0.3333)
            self.assertEqual(m["outage_metrics"]["tp"], 1)
            self.assertTrue((out_dir / "evaluation_metrics.json").exists())
            self.assertTrue((out_dir / "per_run_comparison.csv").exists())

    def test_guards_tampered_hashes_duplicates_mismatch_zero_denom_and_inrepo_truth(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            preds = [{"run": "r1", "predicted_is_leak": False, "predicted_status": "Normal"}]
            truth = [{"run": "r1", "actual_scenario": "normal", "is_leak": "false"}]
            pred_path, man_path, truth_path = self._write_fixture_bundle(tmp, preds, truth)

            # Zero denominator -> None (never 100%)
            scored = score_prediction_cohort(preds, load_truth_csv(truth_path))
            self.assertIsNone(scored["binary_metrics"]["precision"])
            self.assertIsNone(scored["binary_metrics"]["recall"])
            self.assertIsNone(scored["binary_metrics"]["f1"])

            # Mismatched bundle rejected
            with self.assertRaises(ValueError):
                load_and_verify_predictions(pred_path, man_path, expected_bundle_id="wrong-bundle")

            # Tampered SHA-256 rejected
            pred_path.write_text(json.dumps([{"run": "r1", "predicted_is_leak": True}]), encoding="utf-8")
            with self.assertRaises(ValueError):
                load_and_verify_predictions(pred_path, man_path)

            # Missing predictions / incomplete join rejected
            with self.assertRaises(ValueError):
                score_prediction_cohort([], load_truth_csv(truth_path))

            # Duplicate run IDs rejected
            truth_dup = tmp / "truth_dup.csv"
            truth_dup.write_text("run,actual_scenario,is_leak\nr1,normal,false\nr1,normal,false\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                load_truth_csv(truth_dup)

        # In-repo file rejected as private truth path
        in_repo_file = Path("analytics/evaluation/phase2-d82affa03f950fc8/frozen_predictions.csv")
        with self.assertRaises(ValueError):
            check_external_truth_path(in_repo_file)


if __name__ == "__main__":
    unittest.main()
