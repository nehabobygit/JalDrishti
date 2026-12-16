"""Adapt Member 1 and Member 2 payloads for the JalDrishti dashboard."""

import csv
import math
from pathlib import Path


READINGS_HEADER = ("run", "step", "flow_lps", "p1_m", "p2_m", "p3_m")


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
    if zone is not None and zone not in {"A", "B", "C"}:
        raise ValueError("zone must be A, B, C or null")
    if alternative is not None and alternative not in {"A", "B", "C"}:
        raise ValueError("alternative must be A, B, C or null")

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
        if not isinstance(item, dict) or item.get("zone") not in {"A", "B", "C"}:
            raise ValueError("Each incident must identify zone A, B or C")
        clean_incidents.append({
            "zone": item["zone"],
            "lossLitres": nonnegative_number_from(item, "lossLitres", "estimated_loss_litres"),
            "affectedNodes": nonnegative_number_from(item, "affectedNodes", "affected_nodes"),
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
