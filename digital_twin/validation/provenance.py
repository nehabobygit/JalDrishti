"""Trace normalized observations to the four independently retrieved source copies."""

import csv
import re
from decimal import Decimal


SOURCE_FILES = {
    "requirements": "BWSSB Population and Water Supply Requirements.csv",
    "consumption": "BWSSB Consumption Categories.csv",
    "system": "BWSSB Water Supply System Key Figures.csv",
    "case_study": "Bengaluru_Leak_Rates_Sourced.csv",
}
CATALOG = {
    "requirements": "https://data.opencity.in/dataset/bwssb-data/resource/dbb852ab-1440-49f0-835a-bdcad29b7643",
    "consumption": "https://data.opencity.in/dataset/bwssb-data/resource/792e5ea0-5960-4517-8ecc-f0844b0f1160",
    "system": "https://data.opencity.in/dataset/bwssb-data/resource/c2147e00-7350-4a96-a511-2b4d8a99af5a",
    "case_study": "https://events.development.asia/system/files/materials/2018/10/201810-cases-study-india-non-revenue-water.pdf#page=30",
}
REQUIREMENTS = (
    ("population", "million people"), ("demand", "MLD"), ("demand", "TMC"), ("supply", "MLD"),
    ("supply", "TMC"), ("shortfall_reported", "MLD"), ("shortfall_reported", "TMC"),
)
CONSUMPTION = {"connections": 1, "consumption": 2, "water_accounted": 3, "monetary_demand": 4,
               "revenue_share": 5, "revenue_yield": 6, "non_revenue_water": 2}
SYSTEM_UNIT_MARKERS = {
    "cauvery_supply": "MLD", "served_population": "Millions", "area": "sq. kms",
    "house_connections": "lakhs", "pipeline_length": "kms", "diameter_min": "mm", "diameter_max": "mm",
    "ground_capacity": "ML", "overhead_capacity": "ML", "booster_stations": "nos",
    "monthly_supply": "ML", "per_capita_consumption": "L/day", "average_cost": "Rs/kL",
}
# ADB, slide 30, rectified count, physically measured count, mean L/h.
ADB_VALUES = ((47, 47, 100), (73, 63, 400), (255, 81, 90), (995, 215, 88), (1584, 714, 138), (85, 37, 410))
LEAK_COLUMNS = {("rectified", "count"): 1, ("measured", "count"): 2, ("mean_rate", "L/h"): 3,
                ("mean_rate", "L/s"): 4, ("volume_per_interval", "L/5min"): 5}
MODEL_USES = {
    ("system", 13, "per_capita_consumption", "L/person/day"): "Domestic demand proxy",
    ("system", 14, "average_cost", "INR/kL"): "Valuation of physical losses only",
    ("system", 2, "served_population", "million people"): "Local population guard and reporting denominator",
    ("consumption", 2, "consumption", "ML"): "Domestic denominator for the category mix",
    ("consumption", 3, "consumption", "ML"): "Non-domestic ratio numerator",
    ("consumption", 4, "consumption", "ML"): "Partial non-domestic ratio numerator",
    ("consumption", 5, "consumption", "ML"): "Industrial ratio numerator",
}


def number(value):
    return Decimal(value.replace(",", "").strip())


def compare_record(row, raw):
    values = raw[row.source_row - 1]
    if row.dataset == "requirements":
        if row.year != int(values[0]) or row.category != "Bengaluru":
            raise ValueError("Requirements year/category mapping differs")
        if row.metric == "shortfall_calculated":
            return number(values[2]) - number(values[4]), "demand minus supply", "calculated"
        index = REQUIREMENTS.index((row.metric, row.unit)) + 1
        return number(values[index]), f"column {index + 1}", "projected" if row.year >= 2031 else "historical reference"
    if row.dataset == "consumption":
        if row.category != (values[0] or "Unlabelled total"):
            raise ValueError("Consumption category mapping differs")
        index = CONSUMPTION[row.metric]
        if row.metric == "non_revenue_water" and number(values[2]) != number(values[3]):
            raise ValueError("NRW percentage is duplicated but differs")
        return number(values[index]), f"column {index + 1}", "undated reference"
    if row.dataset == "system":
        label = values[0].replace("???", "")
        if row.category != label:
            raise ValueError(f"System category mapping differs: {row.category!r} vs {label!r}")
        index = int(row.metric in {"diameter_max", "ground_capacity", "overhead_capacity"})
        numbers = re.findall(r"[\d,]+(?:\.\d+)?", values[1])
        marker = SYSTEM_UNIT_MARKERS.get(row.metric)
        if marker and marker not in values[1]:
            raise ValueError(f"Expected {marker} in system source value {values[1]!r}")
        if row.metric == "monthly_supply" and "/month" not in values[0]:
            raise ValueError("Monthly supply source does not give a monthly period")
        scale = 100_000 if row.metric == "house_connections" else 1
        basis = "calculated from undated reference" if scale != 1 else "undated reference"
        return number(numbers[index]) * scale, f"value {index + 1} in column 2 ({values[1]})", basis
    if values[0] != row.category or values[7] != row.source_url or values[8] != row.pdf_url:
        raise ValueError("Case study category or URL differs")
    counts_and_rate = tuple(int(values[index]) for index in (1, 2, 3))
    if counts_and_rate != ADB_VALUES[row.source_row - 2]:
        raise ValueError("Case study counts/rate disagree with the source slide")
    index = LEAK_COLUMNS[row.metric, row.unit]
    if index < 4:
        return Decimal(counts_and_rate[index - 1]), f"ADB slide 30, row {row.source_row - 1}, column {index + 2}", "sourced"
    rate = Decimal(counts_and_rate[2])
    expected = (rate / (3600 if index == 4 else 12)).quantize(Decimal(".000001" if index == 4 else ".001"))
    if expected != number(values[index]):
        raise ValueError("Case study local conversion differs from the source-derived value")
    return expected, f"converted from ADB slide 30, row {row.source_row - 1} mean L/h", "calculated"


def audit_sources(references, source_dir):
    originals = {}
    for group, filename in SOURCE_FILES.items():
        with (source_dir / filename).open(encoding="utf-8-sig", newline="") as stream:
            originals[group] = list(csv.reader(stream, strict=True))
    requirements = originals["requirements"]
    if requirements[0][:4] != ["Year", "Population (Million)", "Water Demand (MLD)", "Water Demand (TMC)"] or \
            requirements[1][4:] != ["MLD", "TMC", "MLD", "TMC"]:
        raise ValueError("Requirements source headers and units differ")
    if originals["consumption"][0] != [
        "Consumption Type", "No of Connections", "Consumption ML", "Water accounted %", "Demand,Lakhs",
        "Revenue share%", "Revenue yield,per ML",
    ]:
        raise ValueError("Consumption source headers and units differ")
    if originals["case_study"][0][1:6] != ["rectified_count", "physically_measured_count", "reported_mean_L_per_hour",
                                          "calculated_mean_L_per_s", "calculated_L_per_5_min"]:
        raise ValueError("Case study source headers and units differ")
    issues = {}
    for issue in references.audit():
        for line in issue["csv_lines"]:
            issues.setdefault(line, []).append(issue["code"])
    evidence = []
    for row in references.observations:
        key = row.dataset, row.source_row, row.metric, row.unit
        use = MODEL_USES.get(key, "Context only")
        if row.dataset == "case_study" and row.source_row >= 4:
            use = {("mean_rate", "L/h"): "Sizes the simulated leak opening",
                   ("measured", "count"): "Positive-sample guard and provenance",
                   ("mean_rate", "L/s"): "Cross-check of opening input",
                   ("volume_per_interval", "L/5min"): "Cross-check of opening input"}.get((row.metric, row.unit), use)
        if row.dataset == "case_study" and row.source_row < 4:
            use = "Billing/usage context, excluded from hydraulic leakage"
        try:
            candidate, cell, basis = compare_record(row, originals[row.dataset])
            status = "pass" if row.value == candidate else "fail"
            details = "|".join(issues.get(row.csv_line, ()))
        except (IndexError, ValueError, KeyError, ArithmeticError) as error:
            candidate, cell, basis, status, details = "", "", "unverified", "fail", str(error)
        external = "ADB primary table verified" if row.dataset == "case_study" else "OpenCity catalog; original bytes unverified"
        evidence.append({"combined_line": row.csv_line, "dataset": row.dataset, "reporting_year": row.year,
                         "source_publication_or_catalog_date": "2018-10-05" if row.dataset == "case_study" else "2025-11-25",
                         "source_file": SOURCE_FILES[row.dataset], "source_row": row.source_row,
                         "source_field": cell, "category": row.category, "metric": row.metric, "unit": row.unit,
                         "combined_value": str(row.value), "source_or_recomputed_value": str(candidate), "basis": basis,
                         "model_use": use, "catalog_or_primary_url": CATALOG[row.dataset],
                         "external_evidence": external, "status": status,
                         "source_evidence_status": "pass" if row.dataset == "case_study" else "warning",
                         "issue_codes_or_error": details})
    return evidence
