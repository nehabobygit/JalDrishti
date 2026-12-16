"""Automated validation tests for Bengaluru field-measured leakage reference module."""

from __future__ import annotations

import hashlib
import json
import re
import tempfile
import unittest
from pathlib import Path

import pandas as pd

from analytics.leakage_reference import (
    LEAKAGE_CSV_FILENAME,
    LEAKAGE_PDF_FILENAME,
    run_leakage_reference,
)

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
RAW_DIR = REPO_ROOT / "data" / "raw"
PROCESSED_DIR = REPO_ROOT / "data" / "processed"


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class TestLeakageReference(unittest.TestCase):
    """Validate leakage rate conversions, projections, 3039/3041 discrepancy, and WNTR references."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.raw_hashes_before = {
            name: _sha256(RAW_DIR / name)
            for name in (LEAKAGE_CSV_FILENAME, LEAKAGE_PDF_FILENAME)
        }
        cls.payload = run_leakage_reference(RAW_DIR, PROCESSED_DIR)
        cls.df = pd.read_csv(PROCESSED_DIR / "leakage_reference.csv")
        cls.val_df = pd.read_csv(PROCESSED_DIR / "leakage_validation_report.csv")
        with (PROCESSED_DIR / "leakage_reference.json").open("r", encoding="utf-8") as f:
            cls.ref_json = json.load(f)

    def test_raw_source_files_preserved_unmodified(self) -> None:
        for name, expected_hash in self.raw_hashes_before.items():
            self.assertEqual(_sha256(RAW_DIR / name), expected_hash)

    def test_three_output_files_generated(self) -> None:
        for fname in (
            "leakage_reference.csv",
            "leakage_reference.json",
            "leakage_validation_report.csv",
        ):
            self.assertTrue((PROCESSED_DIR / fname).is_file())

    def test_mathematical_rate_and_projection_formulas(self) -> None:
        self.assertEqual(len(self.df), 6)
        for _, row in self.df.iterrows():
            l_hr = float(row["reported_mean_l_per_hour"])
            rectified = int(row["rectified_count"])

            expected_l_s = l_hr / 3600.0
            expected_l_5m = expected_l_s * 300.0
            expected_monthly = rectified * l_hr * 6.0 * 15.0

            self.assertAlmostEqual(float(row["calculated_l_per_s"]), expected_l_s, places=6)
            self.assertAlmostEqual(float(row["reported_csv_l_per_s"]), expected_l_s, places=6)
            self.assertAlmostEqual(float(row["calculated_l_per_5_min"]), expected_l_5m, places=3)
            self.assertAlmostEqual(float(row["reported_csv_l_per_5_min"]), expected_l_5m, places=3)
            self.assertAlmostEqual(float(row["projected_monthly_loss_litres_6h_15d"]), expected_monthly)
            self.assertTrue(bool(row["l_per_s_consistent"]))
            self.assertTrue(bool(row["l_per_5_min_consistent"]))
            self.assertTrue(bool(row["monthly_loss_consistent"]))

    def test_reported_totals_and_3039_vs_3041_discrepancy(self) -> None:
        self.assertEqual(int(self.df["physically_measured_count"].sum()), 1157)
        self.assertEqual(int(self.df["rectified_count"].sum()), 3039)
        self.assertEqual(int(self.df["projected_monthly_loss_litres_6h_15d"].sum()), 35_806_680)

        all_metrics = self.ref_json["calculated_metrics"]["all_categories_combined"]
        self.assertEqual(all_metrics["total_physically_measured_cases"], 1157)
        self.assertEqual(all_metrics["total_rectified_cases"], 3039)
        self.assertEqual(all_metrics["reported_repartition_and_header_cases"], 3041)
        self.assertEqual(all_metrics["rectified_vs_reported_3041_diff"], 2)
        self.assertEqual(all_metrics["total_projected_monthly_loss_litres"], 35_806_680)

        disc = self.val_df.loc[self.val_df["check_id"] == "LEAK_DISCREPANCY_3039_3041"].iloc[0]
        self.assertEqual(disc["status"], "FLAGGED")
        self.assertEqual(disc["severity"], "DISCREPANCY")
        self.assertEqual(int(disc["discrepancy"]), 2)

    def test_physical_vs_commercial_classification(self) -> None:
        phys = self.df[self.df["is_pure_physical_leakage"]]
        non_phys = self.df[~self.df["is_pure_physical_leakage"]]

        self.assertEqual(len(phys), 4)
        self.assertEqual(len(non_phys), 2)
        self.assertEqual(int(phys["rectified_count"].sum()), 2919)
        self.assertEqual(int(phys["physically_measured_count"].sum()), 1047)
        self.assertEqual(int(phys["projected_monthly_loss_litres_6h_15d"].sum()), 32_755_680)
        self.assertEqual(int(non_phys["rectified_count"].sum()), 120)
        self.assertEqual(int(non_phys["physically_measured_count"].sum()), 110)
        self.assertEqual(int(non_phys["projected_monthly_loss_litres_6h_15d"].sum()), 3_051_000)

        self.assertTrue((phys["suitable_for_wntr_leak_rates"] == True).all())
        self.assertTrue((non_phys["suitable_for_wntr_leak_rates"] == False).all())

    def test_wntr_digital_twin_reference_and_constraints(self) -> None:
        self.assertFalse(self.ref_json["metadata"]["is_kengeri_specific"])
        self.assertTrue((self.df["is_kengeri_specific"] == False).all())

        wntr = self.ref_json["wntr_digital_twin_reference"]
        self.assertIn("recommended_physical_leak_rate_bands", wntr)
        self.assertEqual(len(wntr["physical_category_priors"]), 4)
        self.assertEqual(len(wntr["excluded_non_physical_categories"]), 2)
        constraints = wntr["hard_constraints"]
        self.assertIn("do_not_generate_fake_individual_observations", constraints)
        self.assertIn("do_not_use_as_detection_thresholds", constraints)
        self.assertIn("not_kengeri_specific", constraints)

    def test_no_absolute_local_paths_in_leakage_outputs(self) -> None:
        self.assertEqual(self.ref_json["metadata"]["raw_dir"], "data/raw")
        self.assertEqual(self.ref_json["metadata"]["processed_dir"], "data/processed")
        abs_path_pattern = re.compile(r"(?<![A-Za-z0-9+.-])[A-Za-z]:[/\\]|/Users/|/home/|\\\\")
        for fname in (
            "leakage_reference.csv",
            "leakage_reference.json",
            "leakage_validation_report.csv",
        ):
            content = (PROCESSED_DIR / fname).read_text(encoding="utf-8")
            self.assertNotIn(str(REPO_ROOT), content)
            self.assertIsNone(abs_path_pattern.search(content), msg=f"Absolute path in {fname}")

    def test_isolated_temp_output_dir(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            out = Path(tmpdir)
            res = run_leakage_reference(RAW_DIR, out)
            self.assertEqual(res["validation_summary"]["total_checks"], 23)
            self.assertTrue((out / "leakage_reference.json").exists())


if __name__ == "__main__":
    unittest.main()
