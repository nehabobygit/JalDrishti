"""Adapt Member 1, Member 2, and processed Bengaluru analytics payloads for JalDrishti."""

import csv
import json
import math
import re
from pathlib import Path


READINGS_HEADER = ("run", "step", "flow_lps", "p1_m", "p2_m", "p3_m")
DEFAULT_PROCESSED_DIR = Path(__file__).resolve().parent.parent / "data" / "processed"
DEFAULT_BUNDLE_DIR = Path(__file__).resolve().parent.parent / "digital_twin" / "output" / "citywide-200ccc4e9834"
ZONE_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$")


def load_digital_twin_bundle(bundle_dir=DEFAULT_BUNDLE_DIR):
    """Load approved public Digital Twin bundle metadata, baselines, and example runs."""
    base = Path(bundle_dir)
    if (base / "truth.csv").exists() or (base / "private_scenarios.json").exists():
        raise ValueError("Do not load evaluator private truth files into the dashboard adapter")
    manifest = json.loads((base / "manifest.json").read_text(encoding="utf-8"))
    healthy = json.loads((base / "healthy_baseline.json").read_text(encoding="utf-8"))
    examples = json.loads((base / "example_runs.json").read_text(encoding="utf-8"))
    blind = json.loads((base / "blind_runs.json").read_text(encoding="utf-8"))
    return {
        "manifest": manifest,
        "healthy_baseline": healthy,
        "example_runs": examples,
        "blind_runs": blind,
    }


def load_processed_references(processed_dir=DEFAULT_PROCESSED_DIR):
    """Load validated BWSSB summary and physical leakage reference JSON outputs."""
    base = Path(processed_dir)
    with (base / "bwssb_summary.json").open("r", encoding="utf-8") as handle:
        bwssb_summary = json.load(handle)
    with (base / "leakage_reference.json").open("r", encoding="utf-8") as handle:
        leakage_reference = json.load(handle)

    physical_priors = leakage_reference["wntr_digital_twin_reference"]["physical_category_priors"]
    physical_rates = [float(item["mean_l_per_s"]) for item in physical_priors]
    infra = bwssb_summary["calculated_metrics"]["infrastructure"]
    cons = bwssb_summary["calculated_metrics"]["consumption"]

    return {
        "bwssb_summary": bwssb_summary,
        "leakage_reference": leakage_reference,
        "avg_cost_of_water_rs_per_kl": float(infra["avg_cost_of_water_rs_per_kl"]),
        "nrw_pct": float(cons["calculated_nrw_pct"]),
        "physical_leak_rates_lps": physical_rates,
        "physical_leak_range_lps": (min(physical_rates), max(physical_rates)),
    }


def calculate_financial_impact_inr(loss_litres, processed_dir=DEFAULT_PROCESSED_DIR):
    """Estimate cost equivalent in INR from unexplained water loss using BWSSB reference cost."""
    if loss_litres is None or isinstance(loss_litres, bool) or not math.isfinite(loss_litres) or loss_litres < 0:
        raise ValueError("loss_litres must be a finite non-negative number")
    refs = load_processed_references(processed_dir)
    cost_per_kl = refs["avg_cost_of_water_rs_per_kl"]
    return {
        "loss_litres": float(loss_litres),
        "cost_per_kl_inr": cost_per_kl,
        "estimated_cost_inr": round((float(loss_litres) / 1000.0) * cost_per_kl, 2),
        "label": "Estimated cost equivalent based on historical BWSSB reference statistics",
    }


def compare_leak_rate_to_reference(excess_flow_lps, processed_dir=DEFAULT_PROCESSED_DIR):
    """Compare excess flow against historical Bengaluru physical leakage averages."""
    if excess_flow_lps is None or isinstance(excess_flow_lps, bool) or not math.isfinite(excess_flow_lps) or excess_flow_lps <= 0:
        raise ValueError("excess_flow_lps must be a finite positive number")
    refs = load_processed_references(processed_dir)
    low, high = refs["physical_leak_range_lps"]
    if excess_flow_lps < low:
        band = "below"
    elif excess_flow_lps > high:
        band = "above"
    else:
        band = "within"
    return {
        "excess_flow_lps": float(excess_flow_lps),
        "band": band,
        "physical_range_lps": [low, high],
        "label": "Historical reference comparison (BWSSB 4 sub-divisions; not Kengeri)",
    }


def load_readings(path):
    """Load one CSV run and preserve null sensor channels."""
    with Path(path).open("r", newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        if tuple(reader.fieldnames or ()) != READINGS_HEADER:
            raise ValueError("Expected readings.csv header: " + ",".join(READINGS_HEADER))

        rows = []
        runs = set()
        for line, row in enumerate(reader, start=2):
            if not row["run"]:
                raise ValueError("Missing run on CSV line " + str(line))
            runs.add(row["run"])
            if len(runs) != 1:
                raise ValueError("Provide one run at a time")

            def nullable(name):
                value = row[name].strip()
                return None if value == "" else float(value)

            rows.append({
                "run": row["run"],
                "step": int(row["step"]),
                "flow_lps": nullable("flow_lps"),
                "head_m": [nullable("p1_m"), nullable("p2_m"), nullable("p3_m")],
            })

    rows.sort(key=lambda reading: reading["step"])
    if len({reading["step"] for reading in rows}) != len(rows):
        raise ValueError("Duplicate run/step readings are not allowed")
    return rows


def adapt_analysis(result):
    """Whitelist analytics fields before exposing them to the dashboard."""
    if not isinstance(result, dict):
        raise TypeError("Analysis result must be a dictionary")
    status = result.get("status", "Insufficient data")
    if status not in {"Normal", "Suspected leak", "Review needed", "Insufficient data"}:
        raise ValueError("Unsupported analysis status")
    zone = result.get("zone", result.get("predicted_zone"))
    alternative = result.get("alternative", result.get("alternative_zone"))
    if zone is not None and (not isinstance(zone, str) or not ZONE_PATTERN.match(zone)):
        raise ValueError("zone must be a valid zone identifier or null")
    if alternative is not None and (not isinstance(alternative, str) or not ZONE_PATTERN.match(alternative)):
        raise ValueError("alternative must be a valid zone identifier or null")

    def nonnegative_number(*keys):
        value = next((result[key] for key in keys if key in result), None)
        if value is None:
            return None
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
            raise ValueError(keys[0] + " must be a finite non-negative number or null")
        return value

    incidents = result.get("incidents", [])
    if not isinstance(incidents, list):
        raise ValueError("incidents must be a list")
    clean_incidents = []
    for item in incidents:
        if not isinstance(item, dict) or not isinstance(item.get("zone"), str) or not ZONE_PATTERN.match(item["zone"]):
            raise ValueError("Each incident must identify a valid zone")
        clean_incidents.append({
            "zone": item["zone"],
            "lossLitres": nonnegative_number_from(item, "lossLitres", "estimated_loss_litres"),
            "affectedNodes": optional_nonnegative_number_from(item, "affectedNodes", "affected_nodes"),
            "priority": nonnegative_number_from(item, "priority", "priority_score"),
            "reason": str(item.get("reason", "")),
        })

    return {
        "status": status,
        "zone": zone,
        "alternative": alternative,
        "confidence": nonnegative_number("confidence"),
        "estimated_loss_litres": nonnegative_number("estimated_loss_litres", "lossLitres"),
        "affected_nodes": nonnegative_number("affected_nodes", "affectedNodes"),
        "priority_score": nonnegative_number("priority_score", "priority"),
        "reason": str(result.get("reason", "")),
        "incidents": clean_incidents,
    }


def nonnegative_number_from(source, *keys):
    value = next((source[key] for key in keys if key in source), None)
    if value is None:
        raise ValueError(keys[0] + " is required")
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
        raise ValueError(keys[0] + " must be a finite non-negative number")
    return value


def optional_nonnegative_number_from(source, *keys):
    value = next((source[key] for key in keys if key in source), None)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
        raise ValueError(keys[0] + " must be a finite non-negative number or null")
    return value
