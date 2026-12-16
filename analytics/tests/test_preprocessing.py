"""Automated validation tests for BWSSB data preprocessing."""

from __future__ import annotations

import hashlib
import json
import re
import tempfile
import unittest
from pathlib import Path

import pandas as pd

from analytics.preprocessing import (
    CONSUMPTION_FILENAME,
    DEMAND_SUPPLY_FILENAME,
    INFRASTRUCTURE_FILENAME,
    parse_clean_number,
    run_preprocessing,
)

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
RAW_DIR = REPO_ROOT / "data" / "raw"
PROCESSED_DIR = REPO_ROOT / "data" / "processed"


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class TestBwssbPreprocessing(unittest.TestCase):
    """Validate outputs, calculations, anomaly flagging, and raw file integrity."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.raw_hashes_before = {
            name: _sha256(RAW_DIR / name)
            for name in (CONSUMPTION_FILENAME, DEMAND_SUPPLY_FILENAME, INFRASTRUCTURE_FILENAME)
        }
        cls.summary = run_preprocessing(RAW_DIR, PROCESSED_DIR)
        cls.consumption_df = pd.read_csv(PROCESSED_DIR / "consumption_cleaned.csv")
        cls.demand_supply_df = pd.read_csv(PROCESSED_DIR / "demand_supply_cleaned.csv")
        cls.infrastructure_df = pd.read_csv(PROCESSED_DIR / "infrastructure_cleaned.csv")
        cls.validation_df = pd.read_csv(PROCESSED_DIR / "validation_report.csv")
        with (PROCESSED_DIR / "bwssb_summary.json").open("r", encoding="utf-8") as f:
            cls.summary_json = json.load(f)

    def test_raw_files_preserved_unmodified(self) -> None:
        for name, expected_hash in self.raw_hashes_before.items():
            raw_path = RAW_DIR / name
            root_path = REPO_ROOT / name
            self.assertEqual(_sha256(raw_path), expected_hash)
            self.assertFalse(root_path.exists())

    def test_no_absolute_local_paths_in_outputs(self) -> None:
        self.assertEqual(self.summary_json["metadata"]["raw_dir"], "data/raw")
        self.assertEqual(self.summary_json["metadata"]["processed_dir"], "data/processed")
        abs_path_pattern = re.compile(r"(?<![A-Za-z0-9+.-])[A-Za-z]:[/\\]|/Users/|/home/|\\\\")
        for out_file in PROCESSED_DIR.iterdir():
            if out_file.is_file():
                content = out_file.read_text(encoding="utf-8")
                self.assertNotIn(str(REPO_ROOT), content)
                self.assertIsNone(
                    abs_path_pattern.search(content),
                    msg=f"Absolute path found in {out_file.name}",
                )

    def test_all_five_outputs_generated(self) -> None:
        expected_files = {
            "consumption_cleaned.csv",
            "demand_supply_cleaned.csv",
            "infrastructure_cleaned.csv",
            "validation_report.csv",
            "bwssb_summary.json",
        }
        actual = {p.name for p in PROCESSED_DIR.iterdir() if p.is_file()}
        self.assertTrue(expected_files.issubset(actual))

    def test_parse_clean_number(self) -> None:
        self.assertEqual(parse_clean_number("740,000"), 740000.0)
        self.assertEqual(parse_clean_number("49.25%"), 49.25)
        self.assertEqual(parse_clean_number(" 1,623 "), 1623.0)
        self.assertIsNone(parse_clean_number("-"))
        self.assertIsNone(parse_clean_number(""))

    def test_consumption_totals_and_nrw_calculations(self) -> None:
        self.assertEqual(len(self.consumption_df), 5)
        self.assertEqual(int(self.consumption_df["no_of_connections"].sum()), 870141)
        self.assertAlmostEqual(float(self.consumption_df["consumption_ml"].sum()), 21427.0)

        cons_metrics = self.summary_json["calculated_metrics"]["consumption"]
        self.assertAlmostEqual(cons_metrics["total_water_received_ml"], 42223.0)
        self.assertAlmostEqual(cons_metrics["total_accounted_consumption_ml"], 21427.0)
        self.assertAlmostEqual(cons_metrics["unaccounted_gap_ml"], 20796.0)
        self.assertAlmostEqual(cons_metrics["calculated_nrw_pct"], 49.2528, places=4)
        self.assertAlmostEqual(
            float(self.consumption_df["consumption_share_of_accounted_pct"].sum()),
            100.0,
            places=2,
        )

    def test_consumption_discrepancies_flagged_and_source_preserved(self) -> None:
        domestic = self.consumption_df.loc[
            self.consumption_df["consumption_type"] == "Domestic"
        ].iloc[0]
        # Reported source value (44.67) is preserved, never silently overwritten
        self.assertAlmostEqual(float(domestic["reported_water_accounted_pct"]), 44.67)
        self.assertAlmostEqual(float(domestic["calculated_water_accounted_pct"]), 40.2435, places=3)
        self.assertFalse(bool(domestic["water_accounted_pct_consistent"]))

        sanitary = self.consumption_df.loc[
            self.consumption_df["consumption_type"] == "Sanitary Connections"
        ].iloc[0]
        self.assertEqual(sanitary["reported_revenue_yield_raw"], "-")
        self.assertTrue(pd.isna(sanitary["reported_revenue_yield_per_ml"]))

        flagged_ids = set(self.validation_df.loc[self.validation_df["status"] == "FLAGGED", "check_id"])
        self.assertTrue({"CONS_CAT_PCT_01", "CONS_CAT_PCT_04", "CONS_06", "CONS_07"}.issubset(flagged_ids))

    def test_demand_supply_historical_vs_projections_and_discrepancies(self) -> None:
        historical = self.demand_supply_df.loc[~self.demand_supply_df["is_projection"]]
        projections = self.demand_supply_df.loc[self.demand_supply_df["is_projection"]]

        self.assertEqual(historical["year"].tolist(), [2011, 2021])
        self.assertEqual(projections["year"].tolist(), [2031, 2041, 2051])

        # 2021 supply TMC anomaly preserved and flagged
        y2021 = self.demand_supply_df.loc[self.demand_supply_df["year"] == 2021].iloc[0]
        self.assertAlmostEqual(float(y2021["reported_present_supply_tmc"]), 26.7)
        self.assertAlmostEqual(float(y2021["calculated_present_supply_tmc_from_mld"]), 18.69)
        self.assertFalse(bool(y2021["present_supply_unit_consistent"]))

        # 2031-2051 MLD shortfall discrepancies (+620 MLD) preserved and flagged
        for yr, rep, calc in [(2031, 1450.0, 830.0), (2041, 1950.0, 1330.0), (2051, 2650.0, 2030.0)]:
            row = self.demand_supply_df.loc[self.demand_supply_df["year"] == yr].iloc[0]
            self.assertAlmostEqual(float(row["reported_shortfall_mld"]), rep)
            self.assertAlmostEqual(float(row["calculated_shortfall_mld"]), calc)
            self.assertAlmostEqual(float(row["shortfall_mld_diff"]), 620.0)
            self.assertFalse(bool(row["shortfall_mld_consistent"]))

    def test_infrastructure_parsing_units_and_ranges(self) -> None:
        self.assertEqual(len(self.infrastructure_df), 14)
        by_key = self.infrastructure_df.set_index("parameter_key")

        diam = by_key.loc["pipe_diameters_range"]
        self.assertEqual(diam["raw_parameter"], "Pipe diameters??? range")
        self.assertEqual(float(diam["min_value"]), 100.0)
        self.assertEqual(float(diam["max_value"]), 1800.0)
        self.assertEqual(diam["unit"], "mm")

        glr = by_key.loc["ground_level_reservoirs"]
        self.assertEqual(float(glr["numeric_value"]), 57.0)
        self.assertEqual(glr["unit"], "nos")
        self.assertEqual(float(glr["secondary_numeric_value"]), 885.0)
        self.assertEqual(glr["secondary_unit"], "ML")

        infra_metrics = self.summary_json["calculated_metrics"]["infrastructure"]
        self.assertAlmostEqual(infra_metrics["total_storage_capacity_ml"], 918.0)
        self.assertEqual(infra_metrics["total_storage_units"], 93)

    def test_guardrails_and_digital_twin_documentation(self) -> None:
        self.assertFalse(self.summary_json["metadata"]["is_kengeri_specific"])
        self.assertTrue((self.consumption_df["is_kengeri_specific"] == False).all())
        self.assertTrue((self.demand_supply_df["is_kengeri_specific"] == False).all())
        self.assertTrue((self.infrastructure_df["is_kengeri_specific"] == False).all())
        self.assertTrue((self.infrastructure_df["can_use_for_leak_detection"] == False).all())

        guidance = self.summary_json["digital_twin_guidance"]
        self.assertIn("nrw_is_not_physical_leakage", guidance["explicit_constraints"])
        self.assertIn("no_fabricated_sensor_readings", guidance["explicit_constraints"])
        self.assertIn("not_kengeri_specific", guidance["explicit_constraints"])
        self.assertGreaterEqual(len(guidance["can_inform_digital_twin"]), 3)
        self.assertGreaterEqual(len(guidance["cannot_use_for_leak_detection"]), 3)

    def test_pipeline_runs_in_isolated_temp_output_dir(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            out = Path(tmpdir)
            result = run_preprocessing(RAW_DIR, out)
            self.assertEqual(result["validation_summary"]["total_checks"], 37)
            self.assertTrue((out / "bwssb_summary.json").exists())


if __name__ == "__main__":
    unittest.main()
