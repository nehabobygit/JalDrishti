"""Bengaluru field-measured leakage reference preprocessing and validation module."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pandas as pd

from analytics.preprocessing import (
    DEFAULT_PROCESSED_DIR,
    DEFAULT_RAW_DIR,
    _make_check,
    _sanitize_for_json,
    _to_portable_path,
)

LEAKAGE_CSV_FILENAME = "Bengaluru_Leak_Rates_Sourced.csv"
LEAKAGE_PDF_FILENAME = "201810-cases-study-india-non-revenue-water.pdf"

SECONDS_PER_HOUR = 3600.0
FIVE_MIN_SECONDS = 300.0
SUPPLY_HOURS_PER_DAY = 6
SUPPLY_DAYS_PER_MONTH = 15

REPORTED_TOTALS = {
    "physically_measured_cases": 1157,
    "rectified_cases_progress_and_abstract": 3039,
    "repaired_cases_repartition_and_header": 3041,
    "projected_monthly_water_loss_litres": 35_806_680,
    "projected_monthly_water_loss_ml": 35.81,
    "identified_cases_total": 3120,
    "pending_rectification_cases": 81,
}

# Reported per-category monthly water savings (litres/month) from PDF Slide 31
_REPORTED_SLIDE31_SPEC = {
    "Unmetered or unregistered connection": {
        "slide31_label": "No RR number / Meter i.e. (Illigal Connection Leakages)",
        "reported_monthly_litres": 423_000,
        "loss_classification": "commercial_or_unbilled_consumption",
        "is_pure_physical_leakage": False,
        "suitable_for_wntr_leak_rates": False,
        "classification_notes": (
            "Illegal/unregistered connection without RR number/meter. Represents unbilled "
            "authorized/unauthorized consumption (apparent/commercial loss), not physical pipe leakage."
        ),
    },
    "High use on average billing (20 mm)": {
        "slide31_label": "Average Bill but Consuption More (20 mm dia with avg 5 no's of connection)",
        "reported_monthly_litres": 2_628_000,
        "loss_classification": "ambiguous_commercial_and_consumption",
        "is_pure_physical_leakage": False,
        "suitable_for_wntr_leak_rates": False,
        "classification_notes": (
            "Excess consumption above average billing across ~5 connections on a 20 mm supply. "
            "Conflates customer consumption, under-billing/metering errors, and potential private plumbing losses."
        ),
    },
    "Contamination-related joint or borepoint": {
        "slide31_label": "Contamination Leaks (Joint/Borepoint leaks)",
        "reported_monthly_litres": 2_065_500,
        "loss_classification": "physical_leakage",
        "is_pure_physical_leakage": True,
        "suitable_for_wntr_leak_rates": True,
        "classification_notes": (
            "Physical pipe joint or borepoint leakage uncovered during contamination-related "
            "investigations; suitable as a low-flow physical leak reference."
        ),
    },
    "Disconnected household service borepoint": {
        "slide31_label": "HSC Dummy Leakages ( Disconected Borepoints)",
        "reported_monthly_litres": 7_880_400,
        "loss_classification": "physical_leakage",
        "is_pure_physical_leakage": True,
        "suitable_for_wntr_leak_rates": True,
        "classification_notes": (
            "Physical underground leakage at disconnected/dummy household service borepoints; "
            "high-frequency, low-flow physical leak reference."
        ),
    },
    "Other joints, tees, valves and household connections": {
        "slide31_label": "Other Leakages(Joint leak/T leak/Valve leak/HSC)",
        "reported_monthly_litres": 19_673_280,
        "loss_classification": "physical_leakage",
        "is_pure_physical_leakage": True,
        "suitable_for_wntr_leak_rates": True,
        "classification_notes": (
            "Physical distribution-network leakage at joints, tees, valves, and household service "
            "connections; dominant physical leak class (52.1% of rectified count)."
        ),
    },
    "End caps and major leaks": {
        "slide31_label": "End Cap and Major Leakages",
        "reported_monthly_litres": 3_136_500,
        "loss_classification": "physical_leakage",
        "is_pure_physical_leakage": True,
        "suitable_for_wntr_leak_rates": True,
        "classification_notes": (
            "Physical leakage at pipe end caps and major main/sub-main failures; highest "
            "per-event physical leak rate in the field dataset."
        ),
    },
}


def inspect_leakage_reference_csv(raw_dir: Path = DEFAULT_RAW_DIR) -> dict[str, Any]:
    """Inspect Bengaluru_Leak_Rates_Sourced.csv structure, columns, types, and provenance."""
    path = raw_dir / LEAKAGE_CSV_FILENAME
    df = pd.read_csv(path, dtype=str, keep_default_na=False)
    return {
        "filename": LEAKAGE_CSV_FILENAME,
        "supporting_pdf": LEAKAGE_PDF_FILENAME,
        "row_count": int(len(df)),
        "column_count": int(len(df.columns)),
        "columns": list(df.columns),
        "empty_or_blank_cells": int((df == "").sum().sum()),
        "source_metadata": {
            "presentation_title": "Cases study in India for Non Revenue Water",
            "presenter": "Jean-Marc LOTTHE, SUEZ India",
            "event": "Asia Water Forum 2018 (ADB HQ, Manila, 5 October 2018)",
            "project_scope": (
                "Helium Gas Based Hidden Leak Detection (HLD) in 4 BWSSB sub-divisions "
                "(NE-3, C-3, SE-1, E-1); 100-450 mm pipes; 1,598.26 km/cycle across 2 cycles"
            ),
            "field_measurement_method": (
                "Excavate leak pit, collect leakage in measuring jar for 1 minute, scale to L/hour, "
                "then project monthly volume assuming 6 supply hours/day and 15 supply days/month (alternate-day supply)."
            ),
        },
        "observations": [
            "Clean 6-row, 9-column table with zero missing cells.",
            "Mixes 4 physical leakage categories with 2 commercial/consumption-related categories.",
            "Reported L/s values are rounded to 6 decimal places and L/5min values to 3 decimal places.",
            "Source Slide 31 sums rectified counts to 3039 while Slide 25 and Slide 31 headers cite 3041 repairs.",
        ],
    }


def process_leakage_reference(
    raw_dir: Path = DEFAULT_RAW_DIR,
) -> tuple[pd.DataFrame, dict[str, Any], list[dict[str, Any]]]:
    """Clean, enrich, classify, and validate Bengaluru_Leak_Rates_Sourced.csv."""
    path = raw_dir / LEAKAGE_CSV_FILENAME
    raw_df = pd.read_csv(path)
    checks: list[dict[str, Any]] = []

    records: list[dict[str, Any]] = []
    for idx, row in raw_df.iterrows():
        category = str(row["category_paraphrased"]).strip()
        rectified = int(row["rectified_count"])
        measured = int(row["physically_measured_count"])
        mean_l_hr = float(row["reported_mean_L_per_hour"])
        reported_l_s = float(row["calculated_mean_L_per_s"])
        reported_l_5m = float(row["calculated_L_per_5_min"])

        calc_l_s = mean_l_hr / SECONDS_PER_HOUR
        calc_l_5m = calc_l_s * FIVE_MIN_SECONDS
        l_s_diff = round(reported_l_s - calc_l_s, 8)
        l_5m_diff = round(reported_l_5m - calc_l_5m, 6)

        proj_l_hr = rectified * mean_l_hr
        proj_l_day = proj_l_hr * SUPPLY_HOURS_PER_DAY
        proj_l_month = rectified * mean_l_hr * SUPPLY_HOURS_PER_DAY * SUPPLY_DAYS_PER_MONTH

        spec = _REPORTED_SLIDE31_SPEC[category]
        reported_month_l = spec["reported_monthly_litres"]
        month_diff = proj_l_month - reported_month_l

        l_s_ok = abs(l_s_diff) <= 1e-6
        l_5m_ok = abs(l_5m_diff) <= 1e-3
        month_ok = abs(month_diff) < 1e-6

        records.append(
            {
                "category_paraphrased": category,
                "slide31_original_label": spec["slide31_label"],
                "loss_classification": spec["loss_classification"],
                "is_pure_physical_leakage": spec["is_pure_physical_leakage"],
                "suitable_for_wntr_leak_rates": spec["suitable_for_wntr_leak_rates"],
                "rectified_count": rectified,
                "physically_measured_count": measured,
                "measurement_coverage_pct": round((measured / rectified) * 100.0, 2),
                "reported_mean_l_per_hour": mean_l_hr,
                "reported_csv_l_per_s": reported_l_s,
                "calculated_l_per_s": round(calc_l_s, 6),
                "l_per_s_diff": l_s_diff,
                "l_per_s_consistent": l_s_ok,
                "reported_csv_l_per_5_min": reported_l_5m,
                "calculated_l_per_5_min": round(calc_l_5m, 3),
                "l_per_5_min_diff": l_5m_diff,
                "l_per_5_min_consistent": l_5m_ok,
                "projected_total_l_per_hour": proj_l_hr,
                "projected_daily_loss_litres_6h": proj_l_day,
                "projected_monthly_loss_litres_6h_15d": proj_l_month,
                "reported_slide31_monthly_loss_litres": reported_month_l,
                "monthly_loss_diff_litres": month_diff,
                "monthly_loss_consistent": month_ok,
                "flow_rate_unit": "L/s",
                "hourly_rate_unit": "L/hour",
                "step_volume_unit": "L/5min",
                "monthly_volume_unit": "litres/month",
                "supply_hours_per_day_assumed": SUPPLY_HOURS_PER_DAY,
                "supply_days_per_month_assumed": SUPPLY_DAYS_PER_MONTH,
                "geographic_scope": "BWSSB 4 sub-divisions (NE-3, C-3, SE-1, E-1) — Not Kengeri",
                "is_kengeri_specific": False,
                "classification_notes": spec["classification_notes"],
                "source_section": str(row["source_section"]).strip(),
                "source_url": str(row["source_url"]).strip(),
                "pdf_url": str(row["pdf_url"]).strip(),
            }
        )

        row_id = f"ROW_{idx + 1:02d}"
        checks.append(
            _make_check(
                f"LEAK_RATE_LS_{row_id}",
                "leakage_reference",
                f"{category} - L/hour to L/s",
                "unit_conversion",
                "INFO" if l_s_ok else "DISCREPANCY",
                "PASS" if l_s_ok else "FLAGGED",
                reported_l_s,
                round(calc_l_s, 6),
                l_s_diff,
                "L/s",
                f"{mean_l_hr:.0f} L/hour / 3600 = {calc_l_s:.6f} L/s (matches CSV within rounding).",
            )
        )
        checks.append(
            _make_check(
                f"LEAK_RATE_5M_{row_id}",
                "leakage_reference",
                f"{category} - L/s to L/5min",
                "unit_conversion",
                "INFO" if l_5m_ok else "DISCREPANCY",
                "PASS" if l_5m_ok else "FLAGGED",
                reported_l_5m,
                round(calc_l_5m, 3),
                l_5m_diff,
                "L/5min",
                f"{calc_l_s:.6f} L/s * 300 = {calc_l_5m:.3f} L/5min (matches CSV within rounding).",
            )
        )
        checks.append(
            _make_check(
                f"LEAK_MONTHLY_{row_id}",
                "leakage_reference",
                f"{category} - Projected Monthly Loss",
                "formula_consistency",
                "INFO" if month_ok else "DISCREPANCY",
                "PASS" if month_ok else "FLAGGED",
                reported_month_l,
                int(proj_l_month),
                int(month_diff),
                "litres/month",
                f"{rectified} * {mean_l_hr:.0f} * 6 * 15 = {int(proj_l_month):,} litres/month.",
            )
        )

    df = pd.DataFrame(records)

    total_rectified = int(df["rectified_count"].sum())
    total_measured = int(df["physically_measured_count"].sum())
    total_monthly_litres = int(df["projected_monthly_loss_litres_6h_15d"].sum())
    total_monthly_ml = round(total_monthly_litres / 1_000_000.0, 4)

    # Aggregate checks against reported PDF figures
    checks.append(
        _make_check(
            "LEAK_TOT_MEASURED",
            "leakage_reference",
            "Total physically measured cases",
            "sum_consistency",
            "INFO" if total_measured == REPORTED_TOTALS["physically_measured_cases"] else "DISCREPANCY",
            "PASS" if total_measured == REPORTED_TOTALS["physically_measured_cases"] else "FLAGGED",
            REPORTED_TOTALS["physically_measured_cases"],
            total_measured,
            REPORTED_TOTALS["physically_measured_cases"] - total_measured,
            "cases",
            "Sum of physically measured cases across all 6 categories equals 1157.",
        )
    )
    checks.append(
        _make_check(
            "LEAK_TOT_RECTIFIED",
            "leakage_reference",
            "Total rectified cases (Slide 24 & Slide 31 row sum)",
            "sum_consistency",
            "INFO" if total_rectified == REPORTED_TOTALS["rectified_cases_progress_and_abstract"] else "DISCREPANCY",
            "PASS" if total_rectified == REPORTED_TOTALS["rectified_cases_progress_and_abstract"] else "FLAGGED",
            REPORTED_TOTALS["rectified_cases_progress_and_abstract"],
            total_rectified,
            REPORTED_TOTALS["rectified_cases_progress_and_abstract"] - total_rectified,
            "cases",
            "Sum of rectified_count across the 6 categories equals 3039 (matches Slide 24: 2329 + 710 = 3039 and Slide 31 Total row).",
        )
    )
    checks.append(
        _make_check(
            "LEAK_TOT_MONTHLY_LOSS",
            "leakage_reference",
            "Projected monthly water loss (litres)",
            "sum_consistency",
            "INFO" if total_monthly_litres == REPORTED_TOTALS["projected_monthly_water_loss_litres"] else "DISCREPANCY",
            "PASS" if total_monthly_litres == REPORTED_TOTALS["projected_monthly_water_loss_litres"] else "FLAGGED",
            REPORTED_TOTALS["projected_monthly_water_loss_litres"],
            total_monthly_litres,
            REPORTED_TOTALS["projected_monthly_water_loss_litres"] - total_monthly_litres,
            "litres/month",
            "Sum of Rectified * L/hour * 6 * 15 equals 35,806,680 litres/month (35.81 ML rounded).",
        )
    )

    repair_diff = REPORTED_TOTALS["repaired_cases_repartition_and_header"] - total_rectified
    checks.append(
        _make_check(
            "LEAK_DISCREPANCY_3039_3041",
            "leakage_reference",
            "Total repairs: 3039 vs 3041 across SUEZ slides",
            "cross_slide_reconciliation",
            "DISCREPANCY",
            "FLAGGED",
            REPORTED_TOTALS["repaired_cases_repartition_and_header"],
            total_rectified,
            repair_diff,
            "cases",
            (
                "Slide 24 (2329 + 710 = 3039) and the 6-row sum in Slide 31 (47+73+255+995+1584+85 = 3039) "
                "total 3039 rectified cases, and 35,806,680 L/month is computed from those 3039 rows. "
                "However, Slide 25 (1463+995+122+52+306+103 = 3041) and Slide 31's subtitle/footer labels "
                "('attending 3041. of Leak Repairs', 'For 3041 no of Leaks') state 3041 (+2 cases). "
                "Preserved without silently modifying source counts."
            ),
        )
    )

    phys_df = df[df["is_pure_physical_leakage"]]
    non_phys_df = df[~df["is_pure_physical_leakage"]]

    phys_rectified = int(phys_df["rectified_count"].sum())
    phys_measured = int(phys_df["physically_measured_count"].sum())
    phys_monthly_litres = int(phys_df["projected_monthly_loss_litres_6h_15d"].sum())

    non_phys_rectified = int(non_phys_df["rectified_count"].sum())
    non_phys_measured = int(non_phys_df["physically_measured_count"].sum())
    non_phys_monthly_litres = int(non_phys_df["projected_monthly_loss_litres_6h_15d"].sum())

    checks.append(
        _make_check(
            "LEAK_CATEGORY_SEPARATION",
            "leakage_reference",
            "Physical leakage vs commercial/consumption categories",
            "domain_classification",
            "WARNING",
            "FLAGGED",
            f"All 6 categories combined ({total_rectified} cases, {total_monthly_litres:,} L/mo)",
            f"Physical={phys_rectified} cases ({phys_monthly_litres:,} L/mo); Commercial/Ambiguous={non_phys_rectified} cases ({non_phys_monthly_litres:,} L/mo)",
            f"{non_phys_rectified} non-physical/ambiguous cases separated",
            "cases & L/month",
            (
                "2 of 6 categories ('Unmetered or unregistered connection' and 'High use on average billing (20 mm)') "
                "represent commercial/unbilled consumption rather than pure physical pipe leakage and are excluded "
                "from WNTR physical leak-rate calibration."
            ),
        )
    )

    phys_measured_weighted_l_hr = float(
        (phys_df["physically_measured_count"] * phys_df["reported_mean_l_per_hour"]).sum()
        / phys_measured
    )
    phys_rectified_weighted_l_hr = float(
        (phys_df["rectified_count"] * phys_df["reported_mean_l_per_hour"]).sum()
        / phys_rectified
    )

    metrics = {
        "all_categories_combined": {
            "category_count": int(len(df)),
            "total_rectified_cases": total_rectified,
            "total_physically_measured_cases": total_measured,
            "reported_repartition_and_header_cases": REPORTED_TOTALS["repaired_cases_repartition_and_header"],
            "rectified_vs_reported_3041_diff": repair_diff,
            "total_projected_monthly_loss_litres": total_monthly_litres,
            "total_projected_monthly_loss_ml": total_monthly_ml,
            "reported_slide31_monthly_loss_ml": REPORTED_TOTALS["projected_monthly_water_loss_ml"],
        },
        "physical_leakage_subset": {
            "category_count": int(len(phys_df)),
            "categories": phys_df["category_paraphrased"].tolist(),
            "rectified_cases": phys_rectified,
            "share_of_rectified_pct": round((phys_rectified / total_rectified) * 100.0, 2),
            "physically_measured_cases": phys_measured,
            "share_of_measured_pct": round((phys_measured / total_measured) * 100.0, 2),
            "projected_monthly_loss_litres": phys_monthly_litres,
            "share_of_projected_monthly_loss_pct": round(
                (phys_monthly_litres / total_monthly_litres) * 100.0, 2
            ),
            "weighted_mean_by_measured_l_per_hour": round(phys_measured_weighted_l_hr, 4),
            "weighted_mean_by_measured_l_per_s": round(phys_measured_weighted_l_hr / SECONDS_PER_HOUR, 6),
            "weighted_mean_by_measured_l_per_5_min": round(
                (phys_measured_weighted_l_hr / SECONDS_PER_HOUR) * FIVE_MIN_SECONDS, 3
            ),
            "weighted_mean_by_rectified_l_per_hour": round(phys_rectified_weighted_l_hr, 4),
            "weighted_mean_by_rectified_l_per_s": round(
                phys_rectified_weighted_l_hr / SECONDS_PER_HOUR, 6
            ),
            "weighted_mean_by_rectified_l_per_5_min": round(
                (phys_rectified_weighted_l_hr / SECONDS_PER_HOUR) * FIVE_MIN_SECONDS, 3
            ),
        },
        "commercial_and_ambiguous_subset": {
            "category_count": int(len(non_phys_df)),
            "categories": non_phys_df["category_paraphrased"].tolist(),
            "rectified_cases": non_phys_rectified,
            "share_of_rectified_pct": round((non_phys_rectified / total_rectified) * 100.0, 2),
            "physically_measured_cases": non_phys_measured,
            "projected_monthly_loss_litres": non_phys_monthly_litres,
            "share_of_projected_monthly_loss_pct": round(
                (non_phys_monthly_litres / total_monthly_litres) * 100.0, 2
            ),
        },
    }

    return df, metrics, checks


def build_wntr_digital_twin_reference(df: pd.DataFrame, metrics: dict[str, Any]) -> dict[str, Any]:
    """Build structured reference priors for Neha's WNTR Digital Twin scenarios."""
    phys_df = df[df["suitable_for_wntr_leak_rates"]].copy()
    phys_subset = metrics["physical_leakage_subset"]

    category_priors = []
    for _, r in phys_df.iterrows():
        category_priors.append(
            {
                "category": r["category_paraphrased"],
                "slide31_label": r["slide31_original_label"],
                "sample_size_measured": int(r["physically_measured_count"]),
                "rectified_count": int(r["rectified_count"]),
                "mean_l_per_hour": float(r["reported_mean_l_per_hour"]),
                "mean_l_per_s": float(r["calculated_l_per_s"]),
                "mean_l_per_5_min": float(r["calculated_l_per_5_min"]),
                "wntr_role": (
                    "major_leak_or_end_cap_scenario"
                    if r["reported_mean_l_per_hour"] >= 400
                    else "typical_distribution_joint_or_hsc_leak"
                    if r["reported_mean_l_per_hour"] >= 130
                    else "background_or_borepoint_leak"
                ),
            }
        )

    return {
        "intended_recipient_module": "scenario (Neha's WNTR Digital Twin simulation)",
        "provenance": "BWSSB Central/4-subdivision HLD project (SUEZ India, Asia Water Forum 2018); pipes 100-450 mm.",
        "recommended_physical_leak_rate_bands": {
            "small_borepoint_or_joint_leak": {
                "range_l_per_s": [0.024444, 0.025],
                "range_l_per_hour": [88.0, 90.0],
                "range_l_per_5_min": [7.333, 7.5],
                "basis": "Disconnected household service borepoint (n=215) and contamination joint/borepoint (n=81).",
            },
            "typical_distribution_joint_tee_valve_hsc_leak": {
                "mean_l_per_s": 0.038333,
                "mean_l_per_hour": 138.0,
                "mean_l_per_5_min": 11.5,
                "basis": "Other joints, tees, valves and household connections (n=714 measured; 1,584 rectified).",
            },
            "major_leak_or_end_cap": {
                "mean_l_per_s": 0.113889,
                "mean_l_per_hour": 410.0,
                "mean_l_per_5_min": 34.167,
                "basis": "End caps and major leaks (n=37 measured; 85 rectified).",
            },
            "physical_weighted_mean_across_measured": {
                "mean_l_per_s": phys_subset["weighted_mean_by_measured_l_per_s"],
                "mean_l_per_hour": phys_subset["weighted_mean_by_measured_l_per_hour"],
                "mean_l_per_5_min": phys_subset["weighted_mean_by_measured_l_per_5_min"],
                "basis": f"Weighted across {phys_subset['physically_measured_cases']} physically measured physical leaks.",
            },
        },
        "physical_category_priors": category_priors,
        "excluded_non_physical_categories": df.loc[
            ~df["suitable_for_wntr_leak_rates"],
            ["category_paraphrased", "loss_classification", "reported_mean_l_per_hour", "classification_notes"],
        ].to_dict(orient="records"),
        "hard_constraints": {
            "do_not_generate_fake_individual_observations": (
                "Only category-level means (n=1,047 physical, n=110 commercial/ambiguous) are reported; "
                "do not fabricate individual field jar-test records."
            ),
            "do_not_use_as_detection_thresholds": (
                "Field means (0.024-0.114 L/s) are scenario magnitude priors for WNTR simulation, NOT "
                "alarm thresholds for the detection engine; local DMA demand variability, sensor noise, "
                "and refill transients govern detector thresholds."
            ),
            "not_kengeri_specific": (
                "Measurements come from BWSSB sub-divisions NE-3, C-3, SE-1, and E-1 (not Kengeri Satellite Town)."
            ),
        },
    }


def run_leakage_reference(
    raw_dir: Path = DEFAULT_RAW_DIR,
    processed_dir: Path = DEFAULT_PROCESSED_DIR,
) -> dict[str, Any]:
    """Execute preprocessing, validation, and output generation for Bengaluru leak rates."""
    processed_dir.mkdir(parents=True, exist_ok=True)

    inspection = inspect_leakage_reference_csv(raw_dir)
    leakage_df, metrics, checks = process_leakage_reference(raw_dir)
    validation_df = pd.DataFrame(checks)

    leakage_df.to_csv(processed_dir / "leakage_reference.csv", index=False)
    validation_df.to_csv(processed_dir / "leakage_validation_report.csv", index=False)

    flagged_df = validation_df[validation_df["status"] == "FLAGGED"]
    payload = {
        "metadata": {
            "raw_dir": _to_portable_path(raw_dir),
            "processed_dir": _to_portable_path(processed_dir),
            "source_csv": LEAKAGE_CSV_FILENAME,
            "source_pdf": LEAKAGE_PDF_FILENAME,
            "geographic_scope": "BWSSB 4 sub-divisions (NE-3, C-3, SE-1, E-1), Bengaluru",
            "is_kengeri_specific": False,
            "data_nature": "Field-measured aggregate category statistics (not synthetic individual observations)",
        },
        "dataset_inspection": inspection,
        "formulas_validated": {
            "leakage_rate_l_per_s": "reported_mean_L_per_hour / 3600",
            "leakage_per_5_min_litres": "leakage_rate_L_per_s * 300",
            "projected_monthly_loss_litres": "rectified_count * reported_mean_L_per_hour * 6 * 15",
        },
        "calculated_metrics": metrics,
        "discrepancy_3039_vs_3041": {
            "rectified_sum_and_slide24_total": 3039,
            "slide25_repartition_and_slide31_header_total": 3041,
            "difference": 2,
            "resolution_policy": (
                "Preserved both counts without altering source data. Slide 31's projected monthly savings "
                "(35,806,680 litres) is mathematically derived from the 3039 category rows."
            ),
        },
        "validation_summary": {
            "total_checks": int(len(validation_df)),
            "passed_checks": int((validation_df["status"] == "PASS").sum()),
            "flagged_checks": int(len(flagged_df)),
            "discrepancy_count": int((validation_df["severity"] == "DISCREPANCY").sum()),
            "warning_count": int((validation_df["severity"] == "WARNING").sum()),
            "flagged_items": flagged_df[
                ["check_id", "record_scope", "severity", "reported_value", "calculated_value", "discrepancy", "message"]
            ].to_dict(orient="records"),
        },
        "wntr_digital_twin_reference": build_wntr_digital_twin_reference(leakage_df, metrics),
    }

    with (processed_dir / "leakage_reference.json").open("w", encoding="utf-8") as f:
        json.dump(_sanitize_for_json(payload), f, indent=2, allow_nan=False)

    return payload


if __name__ == "__main__":
    result = run_leakage_reference()
    vs = result["validation_summary"]
    print(
        f"Leakage reference processing complete: {vs['total_checks']} checks "
        f"({vs['passed_checks']} PASS, {vs['flagged_checks']} FLAGGED: "
        f"{vs['discrepancy_count']} DISCREPANCY, {vs['warning_count']} WARNING)."
    )
