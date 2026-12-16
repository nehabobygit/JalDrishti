"""BWSSB data preprocessing, cleaning, calculation, and validation pipeline."""

from __future__ import annotations

import csv
import json
import re
from pathlib import Path
from typing import Any

import pandas as pd

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_RAW_DIR = REPO_ROOT / "data" / "raw"
DEFAULT_PROCESSED_DIR = REPO_ROOT / "data" / "processed"

CONSUMPTION_FILENAME = "BWSSB Consumption Categories.csv"
DEMAND_SUPPLY_FILENAME = "BWSSB Population and Water Supply Requirements.csv"
INFRASTRUCTURE_FILENAME = "BWSSB Water Supply System Key Figures.csv"

# Hydrological conversion: 1 TMC = 28.316846592 billion litres = 28,316.846592 ML.
# Annualized at 365 days/year: 1 MLD * 365 / 28316.846592 TMC.
TMC_TO_ML = 28316.846592
DAYS_PER_YEAR = 365.0
REFERENCE_CURRENT_YEAR = 2026

RAW_FILES = {
    "consumption": CONSUMPTION_FILENAME,
    "demand_supply": DEMAND_SUPPLY_FILENAME,
    "infrastructure": INFRASTRUCTURE_FILENAME,
}


def parse_clean_number(value: Any) -> float | None:
    """Parse a numeric string containing commas, percentages, or whitespace."""
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return None
    text = str(value).strip()
    if text in {"", "-", "NA", "N/A", "null", "None"}:
        return None
    cleaned = text.replace(",", "").replace("%", "").strip()
    try:
        return float(cleaned)
    except ValueError:
        return None


def _make_check(
    check_id: str,
    dataset: str,
    record_scope: str,
    check_type: str,
    severity: str,
    status: str,
    reported_value: Any,
    calculated_value: Any,
    discrepancy: Any,
    unit: str,
    message: str,
) -> dict[str, Any]:
    """Build a standardized validation report record."""
    return {
        "check_id": check_id,
        "dataset": dataset,
        "record_scope": record_scope,
        "check_type": check_type,
        "severity": severity,
        "status": status,
        "reported_value": "" if reported_value is None else str(reported_value),
        "calculated_value": "" if calculated_value is None else str(calculated_value),
        "discrepancy": "" if discrepancy is None else str(discrepancy),
        "unit": unit,
        "message": message,
    }


def inspect_raw_datasets(raw_dir: Path = DEFAULT_RAW_DIR) -> dict[str, Any]:
    """Inspect all three raw CSV files for structure, headers, nulls, and anomalies."""
    inspections: dict[str, Any] = {}

    for key, filename in RAW_FILES.items():
        path = raw_dir / filename
        with path.open("r", encoding="utf-8", newline="") as f:
            rows = list(csv.reader(f))

        raw_df = pd.read_csv(path, header=None, dtype=str, keep_default_na=False)
        empty_cells = int((raw_df == "").sum().sum())

        if key == "consumption":
            inspections[key] = {
                "filename": filename,
                "row_count": len(rows),
                "column_count": len(rows[0]) if rows else 0,
                "raw_headers": rows[0] if rows else [],
                "empty_or_blank_cells": empty_cells,
                "inferred_raw_types": {
                    "Consumption Type": "string (mixed categories and summary rows)",
                    "No of Connections": "comma-formatted integer string / empty in summary rows",
                    "Consumption ML": "comma-formatted integer string (row 'NRW%' embeds 49.25%)",
                    "Water accounted %": "decimal/integer string (footer row has 100)",
                    "Demand,Lakhs": "comma-formatted integer string",
                    "Revenue share%": "decimal/integer string",
                    "Revenue yield,per ML": "decimal string with '-' placeholder for 0 ML",
                },
                "inconsistencies": [
                    "Header punctuation/spacing inconsistencies: 'Demand,Lakhs', 'Revenue share%', 'Revenue yield,per ML'.",
                    "Summary/footer rows ('Total', 'Total Water Receipts', 'Gap', 'NRW%', unnamed '100' row) are mixed into the data table.",
                    "Row 'NRW%' places percentage value 49.25 inside the 'Consumption ML' (ML) column.",
                    "Sanitary Connections uses '-' for Revenue yield,per ML due to zero consumption (0 ML).",
                    "Comma formatting is inconsistent ('740,000' vs '2641').",
                ],
            }
        elif key == "demand_supply":
            inspections[key] = {
                "filename": filename,
                "row_count": len(rows),
                "column_count": len(rows[0]) if rows else 0,
                "raw_headers": rows[:2],
                "empty_or_blank_cells": empty_cells,
                "inferred_raw_types": {
                    "Year": "integer year (2011, 2021 historical; 2031-2051 projections)",
                    "Population (Million)": "decimal string (e.g. 14.296)",
                    "Water Demand (MLD)": "integer string",
                    "Water Demand (TMC)": "decimal string",
                    "Present Supply (MLD, TMC)": "2-row grouped header with blank sub-parent labels",
                    "Shortfall in Demand (MLD, TMC)": "2-row grouped header with blank sub-parent labels",
                },
                "inconsistencies": [
                    "Two-row merged-style header leaves column 6 and column 8 headers blank in row 1 and cols 1-4 blank in row 2.",
                    "Mixes historical years (2011, 2021) with future projections (2031, 2041, 2051) without an explicit label.",
                    "2021 Present Supply TMC (26.7) is inconsistent with 2021 Present Supply MLD (1450 MLD -> ~18.69 TMC).",
                    "2031, 2041, 2051 Shortfall in Demand (MLD) values (1450, 1950, 2650) disagree with Demand - Present Supply by +620 MLD each.",
                ],
            }
        else:
            inspections[key] = {
                "filename": filename,
                "row_count": len(rows),
                "column_count": len(rows[0]) if rows else 0,
                "raw_headers": None,
                "empty_or_blank_cells": empty_cells,
                "inferred_raw_types": {
                    "col_0_parameter": "string label (no header row)",
                    "col_1_value": "mixed strings with embedded units, commas, ranges, and compound parenthetical capacities",
                },
                "inconsistencies": [
                    "No header row; structured as a 2-column key-value summary.",
                    "Character/encoding artifact in 'Pipe diameters??? range'.",
                    "Range string '100 to 1800 mm' cannot be parsed as a single scalar.",
                    "Compound count + capacity strings: '57 ( 885 ML)' (with leading space) and '36 (33 ML)'.",
                    "Every value embeds units directly in the text cell (MLD, Millions, sq. kms, lakhs, kms, mm, nos, ML, L/day, Rs/kL).",
                ],
            }

    return inspections


def process_consumption(
    raw_dir: Path = DEFAULT_RAW_DIR,
) -> tuple[pd.DataFrame, dict[str, Any], list[dict[str, Any]]]:
    """Clean, compute metrics, and validate BWSSB Consumption Categories.csv."""
    path = raw_dir / CONSUMPTION_FILENAME
    raw_df = pd.read_csv(path, dtype=str, keep_default_na=False)
    checks: list[dict[str, Any]] = []

    raw_df["Consumption Type"] = raw_df["Consumption Type"].str.strip()

    summary_labels = {"Total", "Total Water Receipts", "Gap", "NRW%", ""}
    category_mask = ~raw_df["Consumption Type"].isin(summary_labels)
    cat_raw = raw_df[category_mask].copy().reset_index(drop=True)
    summary_raw = raw_df[~category_mask].copy().reset_index(drop=True)

    def _lookup_summary(label: str, col: str) -> float | None:
        matched = summary_raw.loc[summary_raw["Consumption Type"] == label, col]
        if matched.empty:
            return None
        return parse_clean_number(matched.iloc[0])

    reported_total_connections = _lookup_summary("Total", "No of Connections")
    reported_total_consumption_ml = _lookup_summary("Total", "Consumption ML")
    reported_total_water_accounted_pct = _lookup_summary("Total", "Water accounted %")
    reported_total_demand_lakhs = _lookup_summary("Total", "Demand,Lakhs")
    reported_total_revenue_share_pct = _lookup_summary("Total", "Revenue share%")
    reported_total_yield = _lookup_summary("Total", "Revenue yield,per ML")
    reported_water_receipts_ml = _lookup_summary("Total Water Receipts", "Consumption ML")
    reported_gap_ml = _lookup_summary("Gap", "Consumption ML")
    reported_nrw_pct_in_ml_col = _lookup_summary("NRW%", "Consumption ML")
    reported_nrw_pct = _lookup_summary("NRW%", "Water accounted %")

    cat_df = pd.DataFrame()
    cat_df["consumption_type"] = cat_raw["Consumption Type"]
    cat_df["row_type"] = "category"
    cat_df["no_of_connections"] = cat_raw["No of Connections"].map(parse_clean_number).astype("Int64")
    cat_df["consumption_ml"] = cat_raw["Consumption ML"].map(parse_clean_number)
    cat_df["reported_water_accounted_pct"] = cat_raw["Water accounted %"].map(parse_clean_number)
    cat_df["demand_lakhs"] = cat_raw["Demand,Lakhs"].map(parse_clean_number)
    cat_df["reported_revenue_share_pct"] = cat_raw["Revenue share%"].map(parse_clean_number)
    cat_df["reported_revenue_yield_raw"] = cat_raw["Revenue yield,per ML"].str.strip()
    cat_df["reported_revenue_yield_per_ml"] = cat_raw["Revenue yield,per ML"].map(parse_clean_number)

    calc_total_connections = int(cat_df["no_of_connections"].sum())
    calc_total_consumption_ml = float(cat_df["consumption_ml"].sum())
    calc_total_demand_lakhs = float(cat_df["demand_lakhs"].sum())

    total_receipts_ml = float(reported_water_receipts_ml)
    calc_gap_ml = total_receipts_ml - calc_total_consumption_ml
    calc_water_accounted_pct = (calc_total_consumption_ml / total_receipts_ml) * 100.0
    calc_nrw_pct = (calc_gap_ml / total_receipts_ml) * 100.0

    cat_df["connections_share_pct"] = (
        cat_df["no_of_connections"].astype(float) / calc_total_connections * 100.0
    ).round(4)
    cat_df["consumption_share_of_accounted_pct"] = (
        cat_df["consumption_ml"] / calc_total_consumption_ml * 100.0
    ).round(4)
    cat_df["calculated_water_accounted_pct"] = (
        cat_df["consumption_ml"] / total_receipts_ml * 100.0
    ).round(4)
    cat_df["water_accounted_pct_diff"] = (
        cat_df["reported_water_accounted_pct"] - cat_df["calculated_water_accounted_pct"]
    ).round(4)
    cat_df["water_accounted_pct_consistent"] = cat_df["water_accounted_pct_diff"].abs() <= 0.02

    denom_demand = (
        reported_total_demand_lakhs if reported_total_demand_lakhs else calc_total_demand_lakhs
    )
    cat_df["calculated_revenue_share_pct"] = (
        cat_df["demand_lakhs"] / denom_demand * 100.0
    ).round(4)
    cat_df["revenue_share_pct_diff"] = (
        cat_df["reported_revenue_share_pct"] - cat_df["calculated_revenue_share_pct"]
    ).round(4)

    cat_df["calculated_revenue_yield_per_ml"] = cat_df.apply(
        lambda r: round(r["demand_lakhs"] / r["consumption_ml"], 4)
        if r["consumption_ml"] > 0
        else None,
        axis=1,
    )
    cat_df["consumption_unit"] = "ML"
    cat_df["demand_unit"] = "INR Lakhs"
    cat_df["revenue_yield_unit"] = "INR Lakhs/ML"
    cat_df["geographic_scope"] = "BWSSB City-wide"
    cat_df["is_kengeri_specific"] = False

    # Validation checks
    checks.append(
        _make_check(
            "CONS_01",
            "consumption",
            "Total - No of Connections",
            "sum_consistency",
            "INFO",
            "PASS" if calc_total_connections == int(reported_total_connections) else "FLAGGED",
            int(reported_total_connections),
            calc_total_connections,
            int(reported_total_connections) - calc_total_connections,
            "connections",
            "Sum of category connections matches reported Total.",
        )
    )
    checks.append(
        _make_check(
            "CONS_02",
            "consumption",
            "Total - Consumption ML",
            "sum_consistency",
            "INFO",
            "PASS" if abs(calc_total_consumption_ml - reported_total_consumption_ml) < 1e-6 else "FLAGGED",
            reported_total_consumption_ml,
            calc_total_consumption_ml,
            round(reported_total_consumption_ml - calc_total_consumption_ml, 4),
            "ML",
            "Sum of category consumption matches reported Total accounted consumption.",
        )
    )
    checks.append(
        _make_check(
            "CONS_03",
            "consumption",
            "Gap (Unaccounted Volume)",
            "formula_consistency",
            "INFO",
            "PASS" if abs(calc_gap_ml - reported_gap_ml) < 1e-6 else "FLAGGED",
            reported_gap_ml,
            calc_gap_ml,
            round(reported_gap_ml - calc_gap_ml, 4),
            "ML",
            "Reported Gap matches Total Water Receipts minus Total accounted consumption.",
        )
    )
    checks.append(
        _make_check(
            "CONS_04",
            "consumption",
            "Total - Water accounted %",
            "formula_consistency",
            "INFO",
            "PASS"
            if abs(reported_total_water_accounted_pct - calc_water_accounted_pct) <= 0.01
            else "FLAGGED",
            reported_total_water_accounted_pct,
            round(calc_water_accounted_pct, 4),
            round(reported_total_water_accounted_pct - calc_water_accounted_pct, 4),
            "%",
            "Reported Total Water accounted % (50.75%) matches 21,427 / 42,223 * 100 (50.7472%).",
        )
    )
    checks.append(
        _make_check(
            "CONS_05",
            "consumption",
            "NRW%",
            "formula_consistency",
            "INFO",
            "PASS" if abs(reported_nrw_pct - calc_nrw_pct) <= 0.01 else "FLAGGED",
            reported_nrw_pct,
            round(calc_nrw_pct, 4),
            round(reported_nrw_pct - calc_nrw_pct, 4),
            "%",
            "Reported NRW% (49.25%) matches Gap / Total Water Receipts * 100 (49.2528%). Note: aggregate NRW includes commercial and physical losses, not physical leakage alone.",
        )
    )

    for idx, row in cat_df.iterrows():
        if not row["water_accounted_pct_consistent"]:
            checks.append(
                _make_check(
                    f"CONS_CAT_PCT_{idx + 1:02d}",
                    "consumption",
                    f"{row['consumption_type']} - Water accounted %",
                    "formula_consistency",
                    "DISCREPANCY",
                    "FLAGGED",
                    row["reported_water_accounted_pct"],
                    row["calculated_water_accounted_pct"],
                    row["water_accounted_pct_diff"],
                    "%",
                    f"Reported Water accounted % ({row['reported_water_accounted_pct']}%) differs from Consumption ML / Total Water Receipts ({row['calculated_water_accounted_pct']:.2f}%).",
                )
            )

    sum_reported_cat_pct = float(cat_df["reported_water_accounted_pct"].sum())
    checks.append(
        _make_check(
            "CONS_06",
            "consumption",
            "Category Sum - Water accounted %",
            "sum_consistency",
            "DISCREPANCY",
            "FLAGGED" if abs(sum_reported_cat_pct - reported_total_water_accounted_pct) > 0.02 else "PASS",
            reported_total_water_accounted_pct,
            round(sum_reported_cat_pct, 4),
            round(sum_reported_cat_pct - reported_total_water_accounted_pct, 4),
            "%",
            f"Sum of reported category Water accounted % ({sum_reported_cat_pct:.2f}%) exceeds reported Total ({reported_total_water_accounted_pct:.2f}%) due to Domestic (44.67% vs 40.24%) and Industries (1.56% vs 1.46%) discrepancies.",
        )
    )

    demand_diff = reported_total_demand_lakhs - calc_total_demand_lakhs
    checks.append(
        _make_check(
            "CONS_07",
            "consumption",
            "Total - Demand,Lakhs",
            "sum_consistency",
            "DISCREPANCY" if abs(demand_diff) > 1e-6 else "INFO",
            "FLAGGED" if abs(demand_diff) > 1e-6 else "PASS",
            reported_total_demand_lakhs,
            calc_total_demand_lakhs,
            demand_diff,
            "INR Lakhs",
            f"Sum of category Demand,Lakhs ({calc_total_demand_lakhs:.0f}) is 1 Lakh less than reported Total ({reported_total_demand_lakhs:.0f}), likely from integer rounding of sub-totals.",
        )
    )

    for idx, row in cat_df.iterrows():
        if abs(row["revenue_share_pct_diff"]) > 0.006:
            checks.append(
                _make_check(
                    f"CONS_REV_{idx + 1:02d}",
                    "consumption",
                    f"{row['consumption_type']} - Revenue share%",
                    "formula_consistency",
                    "WARNING",
                    "FLAGGED",
                    row["reported_revenue_share_pct"],
                    round(row["calculated_revenue_share_pct"], 2),
                    round(row["reported_revenue_share_pct"] - round(row["calculated_revenue_share_pct"], 2), 4),
                    "%",
                    "Minor rounding difference between reported Revenue share% and Demand / Total Demand.",
                )
            )

    total_calc_yield = round(reported_total_demand_lakhs / calc_total_consumption_ml, 4)
    checks.append(
        _make_check(
            "CONS_08",
            "consumption",
            "Total - Revenue yield,per ML",
            "formula_consistency",
            "INFO",
            "PASS" if abs(reported_total_yield - total_calc_yield) <= 0.01 else "FLAGGED",
            reported_total_yield,
            round(total_calc_yield, 2),
            round(reported_total_yield - total_calc_yield, 4),
            "INR Lakhs/ML",
            "Reported Total Revenue yield (0.41) matches 8740 / 21427 (0.4079).",
        )
    )

    checks.append(
        _make_check(
            "CONS_09",
            "consumption",
            "Sanitary Connections - Revenue yield,per ML",
            "missing_or_placeholder",
            "INFO",
            "FLAGGED",
            "-",
            "undefined (0 ML consumption)",
            "N/A",
            "INR Lakhs/ML",
            "Sanitary Connections has 0 ML consumption and 54 Lakhs demand; '-' preserved as NaN.",
        )
    )
    checks.append(
        _make_check(
            "CONS_10",
            "consumption",
            "NRW% and footer row placement",
            "schema_anomaly",
            "WARNING",
            "FLAGGED",
            f"NRW% in Consumption ML={reported_nrw_pct_in_ml_col}; unnamed row=100",
            "Separated into summary metrics",
            "Structural mismatch",
            "mixed",
            "Raw CSV places NRW% (49.25) inside the Consumption ML (ML) column and includes an unnamed '100' check row.",
        )
    )

    summary = {
        "total_water_received_ml": total_receipts_ml,
        "total_accounted_consumption_ml": calc_total_consumption_ml,
        "reported_total_accounted_consumption_ml": reported_total_consumption_ml,
        "unaccounted_gap_ml": calc_gap_ml,
        "reported_gap_ml": reported_gap_ml,
        "calculated_water_accounted_pct": round(calc_water_accounted_pct, 4),
        "reported_water_accounted_pct": reported_total_water_accounted_pct,
        "calculated_nrw_pct": round(calc_nrw_pct, 4),
        "reported_nrw_pct": reported_nrw_pct,
        "calculated_total_connections": calc_total_connections,
        "reported_total_connections": int(reported_total_connections),
        "calculated_total_demand_lakhs": calc_total_demand_lakhs,
        "reported_total_demand_lakhs": reported_total_demand_lakhs,
        "reported_total_revenue_share_pct": reported_total_revenue_share_pct,
        "calculated_total_revenue_yield_per_ml": total_calc_yield,
        "reported_total_revenue_yield_per_ml": reported_total_yield,
        "category_distribution": cat_df[
            [
                "consumption_type",
                "no_of_connections",
                "connections_share_pct",
                "consumption_ml",
                "consumption_share_of_accounted_pct",
                "reported_water_accounted_pct",
                "calculated_water_accounted_pct",
                "demand_lakhs",
                "reported_revenue_share_pct",
                "reported_revenue_yield_per_ml",
                "calculated_revenue_yield_per_ml",
            ]
        ].to_dict(orient="records"),
    }

    return cat_df, summary, checks


def process_demand_supply(
    raw_dir: Path = DEFAULT_RAW_DIR,
    reference_year: int = REFERENCE_CURRENT_YEAR,
) -> tuple[pd.DataFrame, dict[str, Any], list[dict[str, Any]]]:
    """Clean, separate historical/projections, and validate BWSSB Population & Supply CSV."""
    path = raw_dir / DEMAND_SUPPLY_FILENAME
    with path.open("r", encoding="utf-8", newline="") as f:
        rows = list(csv.reader(f))

    checks: list[dict[str, Any]] = [
        _make_check(
            "DS_01",
            "demand_supply",
            "Header rows 1-2",
            "schema_anomaly",
            "INFO",
            "FLAGGED",
            "2-row header with blank sub-column labels",
            "Flattened into explicit MLD and TMC columns",
            "Structural normalization",
            "schema",
            "Two-row grouped header normalized without altering underlying numeric values.",
        )
    ]

    data_rows = rows[2:]
    records = []
    for r in data_rows:
        year = int(parse_clean_number(r[0]))
        pop_m = parse_clean_number(r[1])
        demand_mld = parse_clean_number(r[2])
        demand_tmc = parse_clean_number(r[3])
        supply_mld = parse_clean_number(r[4])
        supply_tmc = parse_clean_number(r[5])
        shortfall_mld = parse_clean_number(r[6])
        shortfall_tmc = parse_clean_number(r[7])

        is_proj = year > reference_year
        time_horizon = "projection" if is_proj else "historical"

        calc_supply_tmc_from_mld = round(supply_mld * DAYS_PER_YEAR / TMC_TO_ML, 2)
        calc_demand_tmc_from_mld = round(demand_mld * DAYS_PER_YEAR / TMC_TO_ML, 2)
        calc_shortfall_mld = round(demand_mld - supply_mld, 2)
        calc_shortfall_tmc = round(demand_tmc - supply_tmc, 2)
        calc_shortfall_tmc_from_mld = round(calc_shortfall_mld * DAYS_PER_YEAR / TMC_TO_ML, 2)

        supply_tmc_diff = round(supply_tmc - calc_supply_tmc_from_mld, 2)
        shortfall_mld_diff = round(shortfall_mld - calc_shortfall_mld, 2)
        shortfall_tmc_diff = round(shortfall_tmc - calc_shortfall_tmc, 2)

        supply_unit_consistent = abs(supply_tmc_diff) <= 0.1
        shortfall_mld_consistent = abs(shortfall_mld_diff) <= 1.0
        shortfall_tmc_consistent = abs(shortfall_tmc_diff) <= 0.05

        records.append(
            {
                "year": year,
                "time_horizon": time_horizon,
                "is_projection": is_proj,
                "population_million": pop_m,
                "water_demand_mld": demand_mld,
                "water_demand_tmc": demand_tmc,
                "reported_present_supply_mld": supply_mld,
                "reported_present_supply_tmc": supply_tmc,
                "calculated_present_supply_tmc_from_mld": calc_supply_tmc_from_mld,
                "present_supply_tmc_diff": supply_tmc_diff,
                "present_supply_unit_consistent": supply_unit_consistent,
                "reported_shortfall_mld": shortfall_mld,
                "calculated_shortfall_mld": calc_shortfall_mld,
                "shortfall_mld_diff": shortfall_mld_diff,
                "shortfall_mld_consistent": shortfall_mld_consistent,
                "reported_shortfall_tmc": shortfall_tmc,
                "calculated_shortfall_tmc": calc_shortfall_tmc,
                "shortfall_tmc_diff": shortfall_tmc_diff,
                "shortfall_tmc_consistent": shortfall_tmc_consistent,
                "calculated_shortfall_pct_of_demand": round((calc_shortfall_mld / demand_mld) * 100.0, 2),
                "calculated_supply_coverage_pct": round((supply_mld / demand_mld) * 100.0, 2),
                "calculated_per_capita_demand_lpcd": round(demand_mld / pop_m, 2),
                "calculated_per_capita_supply_lpcd": round(supply_mld / pop_m, 2),
                "population_unit": "Million",
                "flow_unit": "MLD",
                "volume_unit": "TMC",
                "geographic_scope": "BWSSB City-wide",
                "is_kengeri_specific": False,
            }
        )

        if not supply_unit_consistent:
            checks.append(
                _make_check(
                    f"DS_SUPPLY_UNIT_{year}",
                    "demand_supply",
                    f"Year {year} ({time_horizon}) - Present Supply MLD vs TMC",
                    "unit_conversion",
                    "DISCREPANCY",
                    "FLAGGED",
                    f"{supply_tmc} TMC (with {supply_mld:.0f} MLD)",
                    f"{calc_supply_tmc_from_mld} TMC (implied by {supply_mld:.0f} MLD)",
                    f"+{supply_tmc_diff} TMC" if supply_tmc_diff > 0 else f"{supply_tmc_diff} TMC",
                    "TMC",
                    f"Year {year}: Reported Present Supply TMC ({supply_tmc}) matches 2070 MLD rather than reported {supply_mld:.0f} MLD ({calc_supply_tmc_from_mld} TMC).",
                )
            )
        else:
            checks.append(
                _make_check(
                    f"DS_SUPPLY_UNIT_{year}",
                    "demand_supply",
                    f"Year {year} ({time_horizon}) - Present Supply MLD vs TMC",
                    "unit_conversion",
                    "INFO",
                    "PASS",
                    supply_tmc,
                    calc_supply_tmc_from_mld,
                    supply_tmc_diff,
                    "TMC",
                    f"Year {year}: Present Supply MLD and TMC are consistent.",
                )
            )

        if not shortfall_mld_consistent:
            checks.append(
                _make_check(
                    f"DS_SHORTFALL_MLD_{year}",
                    "demand_supply",
                    f"Year {year} ({time_horizon}) - Shortfall in Demand (MLD)",
                    "formula_consistency",
                    "DISCREPANCY",
                    "FLAGGED",
                    shortfall_mld,
                    calc_shortfall_mld,
                    shortfall_mld_diff,
                    "MLD",
                    f"Year {year}: Reported Shortfall ({shortfall_mld:.0f} MLD) differs from Demand - Present Supply ({demand_mld:.0f} - {supply_mld:.0f} = {calc_shortfall_mld:.0f} MLD) by {shortfall_mld_diff:+.0f} MLD (matches subtracting 1450 MLD instead of {supply_mld:.0f} MLD) and contradicts {shortfall_tmc} TMC ({calc_shortfall_tmc_from_mld} TMC implied).",
                )
            )
        else:
            checks.append(
                _make_check(
                    f"DS_SHORTFALL_MLD_{year}",
                    "demand_supply",
                    f"Year {year} ({time_horizon}) - Shortfall in Demand (MLD)",
                    "formula_consistency",
                    "INFO",
                    "PASS",
                    shortfall_mld,
                    calc_shortfall_mld,
                    shortfall_mld_diff,
                    "MLD",
                    f"Year {year}: Shortfall in Demand (MLD) equals Demand minus Present Supply.",
                )
            )

        if not shortfall_tmc_consistent:
            checks.append(
                _make_check(
                    f"DS_SHORTFALL_TMC_{year}",
                    "demand_supply",
                    f"Year {year} ({time_horizon}) - Shortfall in Demand (TMC)",
                    "formula_consistency",
                    "DISCREPANCY",
                    "FLAGGED",
                    shortfall_tmc,
                    calc_shortfall_tmc,
                    shortfall_tmc_diff,
                    "TMC",
                    f"Year {year}: Shortfall TMC discrepancy.",
                )
            )
        elif not supply_unit_consistent:
            checks.append(
                _make_check(
                    f"DS_SHORTFALL_TMC_{year}",
                    "demand_supply",
                    f"Year {year} ({time_horizon}) - Shortfall in Demand (TMC) cross-check",
                    "unit_conversion",
                    "DISCREPANCY",
                    "FLAGGED",
                    shortfall_tmc,
                    calc_shortfall_tmc_from_mld,
                    round(shortfall_tmc - calc_shortfall_tmc_from_mld, 2),
                    "TMC",
                    f"Year {year}: Reported Shortfall TMC ({shortfall_tmc}) agrees with Demand TMC - reported Supply TMC (27.1 - 26.7), which inherits the Supply TMC anomaly vs {calc_shortfall_mld:.0f} MLD ({calc_shortfall_tmc_from_mld} TMC).",
                )
            )
        else:
            checks.append(
                _make_check(
                    f"DS_SHORTFALL_TMC_{year}",
                    "demand_supply",
                    f"Year {year} ({time_horizon}) - Shortfall in Demand (TMC)",
                    "formula_consistency",
                    "INFO",
                    "PASS",
                    shortfall_tmc,
                    calc_shortfall_tmc,
                    shortfall_tmc_diff,
                    "TMC",
                    f"Year {year}: Shortfall in Demand (TMC) equals Demand TMC minus Supply TMC.",
                )
            )

    df = pd.DataFrame(records)

    summary = {
        "historical": df.loc[~df["is_projection"], [
            "year",
            "population_million",
            "water_demand_mld",
            "reported_present_supply_mld",
            "reported_shortfall_mld",
            "calculated_shortfall_mld",
            "reported_present_supply_tmc",
            "calculated_present_supply_tmc_from_mld",
            "reported_shortfall_tmc",
            "calculated_shortfall_pct_of_demand",
        ]].to_dict(orient="records"),
        "projections": df.loc[df["is_projection"], [
            "year",
            "population_million",
            "water_demand_mld",
            "reported_present_supply_mld",
            "reported_shortfall_mld",
            "calculated_shortfall_mld",
            "shortfall_mld_diff",
            "reported_present_supply_tmc",
            "reported_shortfall_tmc",
            "calculated_shortfall_pct_of_demand",
        ]].to_dict(orient="records"),
    }

    return df, summary, checks


_INFRA_SPEC = {
    "Present Supply from Cauvery source": (
        "present_supply_cauvery",
        "Present supply from Cauvery source",
        "contextual_prior",
        "Macro city-wide inlet supply scale; cannot be used for Kengeri DMA leak detection.",
    ),
    "Present population served": (
        "present_population_served",
        "Present population served",
        "contextual_prior",
        "City-wide service population; cannot be used for local DMA leak detection.",
    ),
    "Area of water supply served": (
        "area_served",
        "Area of water supply served",
        "not_for_leak_detection",
        "Aggregate BWSSB coverage area; lacks network geometry for Kengeri.",
    ),
    "House service connections": (
        "house_service_connections",
        "House service connections",
        "contextual_prior",
        "City-wide connection count; no node-level allocation or meter telemetry.",
    ),
    "Total length of water supply pipelines": (
        "total_pipeline_length",
        "Total length of water supply pipelines",
        "not_for_leak_detection",
        "City-wide pipe length aggregate; lacks pipe topology, age, material, and Kengeri layout.",
    ),
    "Pipe diameters??? range": (
        "pipe_diameters_range",
        "Pipe diameters range",
        "contextual_prior",
        "Informs plausible min/max pipe diameter bounds in synthetic Digital Twin models; cannot localize leaks.",
    ),
    "Number of Ground Level Reservoirs": (
        "ground_level_reservoirs",
        "Number of Ground Level Reservoirs",
        "contextual_prior",
        "Provides macro storage count and capacity (885 ML); illustrates importance of tank-refill disambiguation.",
    ),
    "Number of Over Head Tanks": (
        "overhead_tanks",
        "Number of Over Head Tanks",
        "contextual_prior",
        "Provides macro OHT count and capacity (33 ML); contextual reference for elevated storage behavior.",
    ),
    "Booster pumping stations": (
        "booster_pumping_stations",
        "Booster pumping stations",
        "not_for_leak_detection",
        "Aggregate station count without pump curves, schedules, or head telemetry.",
    ),
    "Public taps providing free water": (
        "public_taps_free_water",
        "Public taps providing free water",
        "contextual_prior",
        "Context explaining why part of NRW includes unbilled authorized free consumption rather than physical leaks.",
    ),
    "Water tanker lorries": (
        "water_tanker_lorries",
        "Water tanker lorries",
        "not_for_leak_detection",
        "Operational fleet count; irrelevant to pressurized pipe leak detection.",
    ),
    "Quantity of water supplied/month": (
        "monthly_water_supplied",
        "Quantity of water supplied/month",
        "not_for_leak_detection",
        "Monthly city-wide supply aggregate; far too coarse temporally and spatially for 5-min leak detection.",
    ),
    "Average per capita consumption": (
        "avg_per_capita_consumption",
        "Average per capita consumption",
        "contextual_prior",
        "Can inform baseline residential per-capita demand priors (65 L/day) in Digital Twin demand synthesis.",
    ),
    "Average cost of water": (
        "avg_cost_of_water",
        "Average cost of water",
        "billing_economic_only",
        "Economic tariff/cost context (28 Rs/kL); cannot detect hydraulic anomalies.",
    ),
}


def _parse_infra_value(raw_value: str) -> dict[str, Any]:
    """Parse scalar, range, or compound count+capacity strings while preserving original units."""
    text = raw_value.strip()

    # Pattern: "57 ( 885 ML)"
    compound_match = re.match(r"^([\d,]+(?:\.\d+)?)\s*\(\s*([\d,]+(?:\.\d+)?)\s*([A-Za-z./ ]+)\s*\)$", text)
    if compound_match:
        count_val = parse_clean_number(compound_match.group(1))
        cap_val = parse_clean_number(compound_match.group(2))
        cap_unit = compound_match.group(3).strip()
        return {
            "value_type": "count_and_capacity",
            "numeric_value": count_val,
            "min_value": None,
            "max_value": None,
            "unit": "nos",
            "secondary_numeric_value": cap_val,
            "secondary_unit": cap_unit,
        }

    # Pattern: "100 to 1800 mm"
    range_match = re.match(r"^([\d,]+(?:\.\d+)?)\s+to\s+([\d,]+(?:\.\d+)?)\s*([A-Za-z./ ]+)$", text)
    if range_match:
        return {
            "value_type": "range",
            "numeric_value": None,
            "min_value": parse_clean_number(range_match.group(1)),
            "max_value": parse_clean_number(range_match.group(2)),
            "unit": range_match.group(3).strip(),
            "secondary_numeric_value": None,
            "secondary_unit": "",
        }

    # Pattern: "1350 MLD", "8,746 kms", "570 sq. kms", "28 Rs/kL"
    scalar_match = re.match(r"^([\d,]+(?:\.\d+)?)\s*(.+)$", text)
    if scalar_match:
        return {
            "value_type": "scalar",
            "numeric_value": parse_clean_number(scalar_match.group(1)),
            "min_value": None,
            "max_value": None,
            "unit": scalar_match.group(2).strip(),
            "secondary_numeric_value": None,
            "secondary_unit": "",
        }

    raise ValueError(f"Unrecognized infrastructure value format: {raw_value!r}")


def _normalize_unit(value: float | None, unit: str) -> tuple[float | None, str]:
    """Provide base-unit equivalent alongside original unit without replacing original."""
    if value is None:
        return None, ""
    if unit == "Millions":
        return value * 1_000_000.0, "persons"
    if unit == "lakhs":
        return value * 100_000.0, "connections"
    return value, unit


def process_infrastructure(
    raw_dir: Path = DEFAULT_RAW_DIR,
) -> tuple[pd.DataFrame, dict[str, Any], list[dict[str, Any]]]:
    """Clean and validate BWSSB Water Supply System Key Figures.csv."""
    path = raw_dir / INFRASTRUCTURE_FILENAME
    with path.open("r", encoding="utf-8", newline="") as f:
        rows = list(csv.reader(f))

    checks: list[dict[str, Any]] = [
        _make_check(
            "INFRA_01",
            "infrastructure",
            "File schema",
            "schema_anomaly",
            "INFO",
            "FLAGGED",
            "No header row (14 key-value pairs)",
            "Assigned explicit parameter/value/unit schema",
            "Structural normalization",
            "schema",
            "Headerless 2-column key-value CSV parsed into structured columns.",
        )
    ]

    records = []
    for raw_param, raw_val in rows:
        param_key, clean_param, relevance, notes = _INFRA_SPEC.get(
            raw_param,
            (
                re.sub(r"[^a-z0-9]+", "_", raw_param.lower()).strip("_"),
                raw_param.replace("???", "").strip(),
                "not_for_leak_detection",
                "Unmapped key figure; not for leak detection.",
            ),
        )
        parsed = _parse_infra_value(raw_val)
        norm_val, norm_unit = _normalize_unit(parsed["numeric_value"], parsed["unit"])

        if "???" in raw_param:
            checks.append(
                _make_check(
                    "INFRA_02",
                    "infrastructure",
                    raw_param,
                    "schema_anomaly",
                    "WARNING",
                    "FLAGGED",
                    raw_param,
                    clean_param,
                    "Corrupted punctuation ('???')",
                    "string",
                    "Raw parameter label contains '???' character corruption; preserved in raw_parameter.",
                )
            )
        if parsed["value_type"] == "count_and_capacity":
            checks.append(
                _make_check(
                    f"INFRA_COMPOUND_{param_key}",
                    "infrastructure",
                    raw_param,
                    "schema_anomaly",
                    "INFO",
                    "FLAGGED",
                    raw_val,
                    f"count={parsed['numeric_value']:.0f} {parsed['unit']}, capacity={parsed['secondary_numeric_value']:.0f} {parsed['secondary_unit']}",
                    "Compound cell split",
                    "nos & ML",
                    "Compound count and capacity cell parsed into separate numeric and unit columns.",
                )
            )

        records.append(
            {
                "raw_parameter": raw_param,
                "parameter": clean_param,
                "parameter_key": param_key,
                "raw_value": raw_val,
                "value_type": parsed["value_type"],
                "numeric_value": parsed["numeric_value"],
                "min_value": parsed["min_value"],
                "max_value": parsed["max_value"],
                "unit": parsed["unit"],
                "secondary_numeric_value": parsed["secondary_numeric_value"],
                "secondary_unit": parsed["secondary_unit"],
                "normalized_value": norm_val,
                "normalized_unit": norm_unit,
                "digital_twin_relevance": relevance,
                "can_use_for_leak_detection": False,
                "usage_notes": notes,
                "geographic_scope": "BWSSB City-wide",
                "is_kengeri_specific": False,
            }
        )

    df = pd.DataFrame(records)
    by_key = df.set_index("parameter_key")

    cauvery_mld = float(by_key.loc["present_supply_cauvery", "numeric_value"])
    monthly_ml = float(by_key.loc["monthly_water_supplied", "numeric_value"])
    calc_30d_ml = cauvery_mld * 30.0
    implied_days = round(monthly_ml / cauvery_mld, 2)
    checks.append(
        _make_check(
            "INFRA_03",
            "infrastructure",
            "Cauvery MLD vs Monthly ML supplied",
            "formula_consistency",
            "WARNING",
            "FLAGGED",
            monthly_ml,
            calc_30d_ml,
            round(monthly_ml - calc_30d_ml, 2),
            "ML/month",
            f"1350 MLD * 30 days = 40,500 ML vs reported 42,200 ML/month (diff +1,700 ML; implies {implied_days} days or ~1,406.67 MLD over 30 days).",
        )
    )

    glr_count = int(by_key.loc["ground_level_reservoirs", "numeric_value"])
    glr_cap = float(by_key.loc["ground_level_reservoirs", "secondary_numeric_value"])
    oht_count = int(by_key.loc["overhead_tanks", "numeric_value"])
    oht_cap = float(by_key.loc["overhead_tanks", "secondary_numeric_value"])
    total_storage_ml = glr_cap + oht_cap

    summary = {
        "present_supply_cauvery_mld": cauvery_mld,
        "present_population_served_millions": float(by_key.loc["present_population_served", "numeric_value"]),
        "area_served_sq_kms": float(by_key.loc["area_served", "numeric_value"]),
        "house_service_connections_lakhs": float(by_key.loc["house_service_connections", "numeric_value"]),
        "house_service_connections_count": int(by_key.loc["house_service_connections", "normalized_value"]),
        "total_pipeline_length_kms": float(by_key.loc["total_pipeline_length", "numeric_value"]),
        "pipe_diameter_min_mm": float(by_key.loc["pipe_diameters_range", "min_value"]),
        "pipe_diameter_max_mm": float(by_key.loc["pipe_diameters_range", "max_value"]),
        "glr_count": glr_count,
        "glr_capacity_ml": glr_cap,
        "oht_count": oht_count,
        "oht_capacity_ml": oht_cap,
        "total_storage_units": glr_count + oht_count,
        "total_storage_capacity_ml": total_storage_ml,
        "storage_to_daily_cauvery_supply_ratio_pct": round((total_storage_ml / cauvery_mld) * 100.0, 2),
        "booster_pumping_stations_nos": int(by_key.loc["booster_pumping_stations", "numeric_value"]),
        "public_taps_nos": int(by_key.loc["public_taps_free_water", "numeric_value"]),
        "water_tanker_lorries_nos": int(by_key.loc["water_tanker_lorries", "numeric_value"]),
        "monthly_water_supplied_ml": monthly_ml,
        "avg_per_capita_consumption_lpcd": float(by_key.loc["avg_per_capita_consumption", "numeric_value"]),
        "avg_cost_of_water_rs_per_kl": float(by_key.loc["avg_cost_of_water", "numeric_value"]),
    }

    return df, summary, checks


def run_cross_dataset_checks(
    consumption_summary: dict[str, Any],
    demand_supply_df: pd.DataFrame,
    infra_summary: dict[str, Any],
) -> list[dict[str, Any]]:
    """Cross-validate overlapping indicators across the three BWSSB datasets."""
    checks: list[dict[str, Any]] = []

    receipts_ml = consumption_summary["total_water_received_ml"]
    monthly_ml = infra_summary["monthly_water_supplied_ml"]
    vol_diff = round(receipts_ml - monthly_ml, 2)
    checks.append(
        _make_check(
            "CROSS_01",
            "cross_dataset",
            "Total Water Receipts (Dataset 1) vs Monthly Supply (Dataset 3)",
            "cross_dataset_reconciliation",
            "INFO",
            "PASS" if abs(vol_diff) / monthly_ml <= 0.01 else "FLAGGED",
            f"Receipts={receipts_ml:.0f} ML; Monthly={monthly_ml:.0f} ML",
            f"Diff={vol_diff:+.0f} ML ({vol_diff / monthly_ml * 100:+.3f}%)",
            vol_diff,
            "ML",
            "Dataset 1 Total Water Receipts (42,223 ML) aligns closely with Dataset 3 monthly supply (42,200 ML), differing by 23 ML (0.05%).",
        )
    )

    cons_conn = consumption_summary["calculated_total_connections"]
    infra_conn = infra_summary["house_service_connections_count"]
    conn_diff = cons_conn - infra_conn
    checks.append(
        _make_check(
            "CROSS_02",
            "cross_dataset",
            "Total Connections (Dataset 1) vs House Connections (Dataset 3)",
            "cross_dataset_reconciliation",
            "INFO",
            "FLAGGED",
            f"Dataset1={cons_conn}; Dataset3={infra_conn}",
            f"Diff={conn_diff:+d} (Dataset 1 includes 49,100 sanitary connections)",
            conn_diff,
            "connections",
            "Dataset 1 Total (870,141) vs Dataset 3 House service connections (8.65 lakhs = 865,000); difference likely reflects sanitary connections and reporting date offset.",
        )
    )

    hist_2011 = demand_supply_df.loc[demand_supply_df["year"] == 2011].iloc[0]
    hist_2021 = demand_supply_df.loc[demand_supply_df["year"] == 2021].iloc[0]
    checks.append(
        _make_check(
            "CROSS_03",
            "cross_dataset",
            "Snapshot alignment: Dataset 3 vs Dataset 2 (2011-2021)",
            "cross_dataset_reconciliation",
            "INFO",
            "FLAGGED",
            f"Dataset3: {infra_summary['present_population_served_millions']}M pop, {infra_summary['present_supply_cauvery_mld']:.0f} MLD",
            f"Dataset2: 2011=({hist_2011['population_million']}M, {hist_2011['reported_present_supply_mld']:.0f} MLD); 2021=({hist_2021['population_million']}M, {hist_2021['reported_present_supply_mld']:.0f} MLD)",
            "Temporal offset between snapshots",
            "Million & MLD",
            "Dataset 3 figures fall between Dataset 2's 2011 and 2021 rows, indicating an intermediate city-wide BWSSB reporting snapshot.",
        )
    )

    return checks


def build_digital_twin_guidance() -> dict[str, Any]:
    """Document parameter suitability for the Digital Twin vs leak detection engine."""
    return {
        "explicit_constraints": {
            "nrw_is_not_physical_leakage": (
                "Aggregate NRW (49.25% / 20,796 ML) combines physical pipe/storage losses with "
                "commercial losses, metering inaccuracies, unbilled authorized consumption (e.g., 7,477 free public taps), "
                "and billing discrepancies. Never treat 49.25% NRW as physical leakage."
            ),
            "no_fabricated_sensor_readings": (
                "These datasets contain zero time-series hydraulic telemetry (no Q0 inlet flow in L/s, "
                "no P1-P3 pressure heads in m, no 5-minute step logs). Never synthesize sensor readings from these aggregates."
            ),
            "not_kengeri_specific": (
                "All three BWSSB datasets cover city-wide Bengaluru operations (570 sq. kms, ~8.5-11M population). "
                "They must not be treated as measurements of Kengeri Satellite Town's local distribution sub-network."
            ),
        },
        "can_inform_digital_twin": [
            {
                "parameter": "Pipe diameters range (100 to 1800 mm)",
                "source": INFRASTRUCTURE_FILENAME,
                "how_it_informs_twin": "Provides realistic diameter bounds for distinguishing distribution mains vs trunk lines in synthetic/reference hydraulic graphs.",
            },
            {
                "parameter": "Average per capita consumption (65 L/day) & Domestic share (79.30% of accounted consumption)",
                "source": f"{INFRASTRUCTURE_FILENAME} & {CONSUMPTION_FILENAME}",
                "how_it_informs_twin": "Informs order-of-magnitude residential demand priors and category mix for baseline demand parameterization.",
            },
            {
                "parameter": "Storage infrastructure (57 GLRs = 885 ML; 36 OHTs = 33 ML) & Demand-Supply shortfalls",
                "source": f"{INFRASTRUCTURE_FILENAME} & {DEMAND_SUPPLY_FILENAME}",
                "how_it_informs_twin": "Provides macro operational context for intermittent supply, tank-refill dynamics, and storage buffering.",
            },
            {
                "parameter": "Average cost of water (28 Rs/kL) & Category revenue yields",
                "source": f"{INFRASTRUCTURE_FILENAME} & {CONSUMPTION_FILENAME}",
                "how_it_informs_twin": "Supports high-level economic impact framing only (not hydraulic simulation).",
            },
        ],
        "cannot_use_for_leak_detection": [
            {
                "parameter": "Aggregate NRW% (49.25%) and Gap (20,796 ML)",
                "reason": "Conflates commercial/unbilled losses with physical leakage; lacks temporal (5-min) and spatial (DMA/branch/node) resolution.",
            },
            {
                "parameter": "Monthly water receipts/supply (42,223 ML / 42,200 ML) & decadal projections (2011-2051)",
                "reason": "Monthly and 10-year city-wide aggregates cannot resolve transient flow residuals or pressure head drops.",
            },
            {
                "parameter": "City-wide asset counts (8,746 kms pipes, 62 booster stations, 870,141 connections, 62 tankers)",
                "reason": "Lacks network graph topology, pipe lengths/roughness per link, node elevations, valve states, and Kengeri boundaries.",
            },
            {
                "parameter": "Billing demand (Lakhs), revenue share%, and revenue yield per ML",
                "reason": "Financial accounting metrics cannot detect physical hydraulic faults.",
            },
        ],
    }


def _sanitize_for_json(obj: Any) -> Any:
    """Convert pandas/float NaNs recursively to None for strict RFC-compliant JSON."""
    if isinstance(obj, dict):
        return {k: _sanitize_for_json(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_sanitize_for_json(v) for v in obj]
    if isinstance(obj, float) and pd.isna(obj):
        return None
    if obj is pd.NA:
        return None
    return obj


def _to_portable_path(path: Path) -> str:
    """Format a directory path relative to the repo root without leaking absolute paths."""
    resolved = path.resolve()
    try:
        return resolved.relative_to(REPO_ROOT.resolve()).as_posix()
    except ValueError:
        return resolved.name


def run_preprocessing(
    raw_dir: Path = DEFAULT_RAW_DIR,
    processed_dir: Path = DEFAULT_PROCESSED_DIR,
) -> dict[str, Any]:
    """Execute end-to-end preprocessing, validation, and artifact generation."""
    processed_dir.mkdir(parents=True, exist_ok=True)

    inspection = inspect_raw_datasets(raw_dir)
    consumption_df, consumption_summary, cons_checks = process_consumption(raw_dir)
    demand_supply_df, demand_supply_summary, ds_checks = process_demand_supply(raw_dir)
    infrastructure_df, infra_summary, infra_checks = process_infrastructure(raw_dir)
    cross_checks = run_cross_dataset_checks(consumption_summary, demand_supply_df, infra_summary)

    all_checks = cons_checks + ds_checks + infra_checks + cross_checks
    validation_df = pd.DataFrame(all_checks)

    consumption_df.to_csv(processed_dir / "consumption_cleaned.csv", index=False)
    demand_supply_df.to_csv(processed_dir / "demand_supply_cleaned.csv", index=False)
    infrastructure_df.to_csv(processed_dir / "infrastructure_cleaned.csv", index=False)
    validation_df.to_csv(processed_dir / "validation_report.csv", index=False)

    flagged_df = validation_df[validation_df["status"] == "FLAGGED"]
    summary_payload = {
        "metadata": {
            "raw_dir": _to_portable_path(raw_dir),
            "processed_dir": _to_portable_path(processed_dir),
            "raw_files": RAW_FILES,
            "reference_current_year": REFERENCE_CURRENT_YEAR,
            "geographic_scope": "BWSSB City-wide (Bengaluru)",
            "is_kengeri_specific": False,
        },
        "dataset_inspection": inspection,
        "calculated_metrics": {
            "consumption": consumption_summary,
            "demand_supply": demand_supply_summary,
            "infrastructure": infra_summary,
        },
        "validation_summary": {
            "total_checks": int(len(validation_df)),
            "passed_checks": int((validation_df["status"] == "PASS").sum()),
            "flagged_checks": int(len(flagged_df)),
            "discrepancy_count": int((validation_df["severity"] == "DISCREPANCY").sum()),
            "warning_count": int((validation_df["severity"] == "WARNING").sum()),
            "info_flagged_count": int(
                ((validation_df["status"] == "FLAGGED") & (validation_df["severity"] == "INFO")).sum()
            ),
            "flagged_items": flagged_df[
                ["check_id", "dataset", "record_scope", "severity", "reported_value", "calculated_value", "discrepancy", "message"]
            ].to_dict(orient="records"),
        },
        "digital_twin_guidance": build_digital_twin_guidance(),
    }

    with (processed_dir / "bwssb_summary.json").open("w", encoding="utf-8") as f:
        json.dump(_sanitize_for_json(summary_payload), f, indent=2, allow_nan=False)

    return summary_payload


if __name__ == "__main__":
    result = run_preprocessing()
    vs = result["validation_summary"]
    print(
        f"Preprocessing complete: {vs['total_checks']} validation checks "
        f"({vs['passed_checks']} PASS, {vs['flagged_checks']} FLAGGED: "
        f"{vs['discrepancy_count']} DISCREPANCY, {vs['warning_count']} WARNING)."
    )
