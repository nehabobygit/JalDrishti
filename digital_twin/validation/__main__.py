"""Reproduce the Phase 2 validation report tables and optionally generate blind replay."""

import argparse
import csv
import json
from collections import Counter
from hashlib import sha256
from pathlib import Path

import wntr

from ..calibration import physical_leak_profiles
from ..citywide.model import build_city
from ..references import load_references
from ..scenarios import NORMAL
from .baseline import geometry, read_json, transfer_sensitivity, validate_healthy
from .checks import unit_rows
from .evaluation import write_evaluation
from .hydraulics import Solver, sensors
from .provenance import SOURCE_FILES, audit_sources
from .scenarios import check_missing_behavior, published_checks, synthetic_stress
from .signatures import validate_signatures


TWIN = Path(__file__).resolve().parents[1]
DEFAULT_BUNDLE = TWIN / "output" / "citywide-200ccc4e9834"


def write_csv(path, rows):
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=tuple(rows[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def audit(solver, references, profiles, bundle, source_dir, output, workers):
    output = output.resolve()
    if output.is_relative_to((TWIN / "output").resolve()) or output.is_relative_to(bundle.resolve()):
        raise ValueError("The validation report must be written separately from production replay bundles")
    output.mkdir(parents=True, exist_ok=True)

    sources = audit_sources(references, source_dir)
    units = unit_rows()
    parameters, heads, demand = geometry(solver, bundle, references)
    healthy, baselines, hydraulic = validate_healthy(solver, read_json(bundle / "healthy_baseline.json"))
    sensitivity = transfer_sensitivity(solver, healthy)
    normal = solver.solve(NORMAL)
    print("Source mapping, unit checks, and 13-step WNTR/EPANET baseline complete", flush=True)
    signatures, metrics, pairs = validate_signatures(solver, profiles, healthy, normal, bundle, workers)
    print(f"Recalculated {len(signatures)} signature rows and compared {len(pairs)} candidate pairs", flush=True)
    cost = float(references.require("system", "Average cost of water", "average_cost", "INR/kL").value)
    examples, impacts, scenario_meta = published_checks(solver, profiles, healthy, cost, bundle)
    missing = check_missing_behavior()
    stress, stress_replay = synthetic_stress(solver, healthy, cost)
    print(f"Recalculated {len(examples)} zone/scenario checks and {len(impacts)} impact rows", flush=True)

    tables = {"SOURCE_RECORD_AUDIT": sources, "UNIT_VALIDATION": units, "BASELINE_ZONE_VALIDATION": baselines,
              "INTERZONE_SENSITIVITY": sensitivity, "PRESSURE_SIGNATURE_VALIDATION": signatures,
              "SIGNATURE_DETECTABILITY": metrics, "SIGNATURE_NOISE_PAIRS": pairs,
              "SCENARIO_VALIDATION": examples, "IMPACT_VALIDATION": impacts}
    statuses = {name: dict(Counter(row["status"] for row in rows)) for name, rows in tables.items()
                if "status" in rows[0]}
    statuses["HYDRAULIC_PARAMETERS"] = dict(Counter(row["status"] for row in parameters))
    checks = {"missing_readings": missing["status"], "synthetic_stress": stress["status"],
              "total_healthy_inlet_solver_comparison": hydraulic["inlet_comparison"]}
    failed = any(entry.get("fail") for entry in statuses.values()) or "fail" in checks.values()
    summary = {
        "status": "fail" if failed else "warning",
        "bundle": bundle.name, "reference_sha256": references.sha256,
        "input_inp_sha256": sha256(solver.inp.read_bytes()).hexdigest(), "wntr": wntr.__version__, "epanet": "2.2",
        "source_copy_sha256": {name: sha256((source_dir / file).read_bytes()).hexdigest()
                               for name, file in SOURCE_FILES.items()},
        "statuses": statuses, "additional_checks": checks, "reference_groups": dict(Counter(r["dataset"] for r in sources)),
        "source_evidence": dict(Counter(row["source_evidence_status"] for row in sources)),
        "source_discrepancies": references.audit(), "hydraulic_parameter_checks": parameters,
        "reservoir_heads_m": heads, "normal_allocation_per_zone_lps": demand, "hydraulics": hydraulic,
        "healthy_min_m": min(row["minimum_pressure_m"] for row in baselines),
        "healthy_max_engine_pressure_delta_m": max(row["max_engine_pressure_difference_m"] for row in baselines),
        "healthy_max_engine_link_flow_delta_lps": max(row["max_engine_link_flow_difference_lps"] for row in baselines),
        "healthy_max_published_sensor_delta": max(row["max_published_sensor_difference"] for row in baselines),
        "signatures": {"rows": len(signatures), "candidates": len(metrics), "pairs": len(pairs),
                       "below_city_3sigma": sum(row["max_city_sigma"] < 3 for row in metrics),
                       "below_zone_3sigma": sum(row["max_zone_sigma"] < 3 for row in metrics),
                       "pairs_below_3sigma": sum(row["below_3sigma_single_channel"] for row in pairs),
                       "above_three_sigma_plus_normal_refill_envelope": sum(
                           row["above_three_sigma_plus_normal_refill_envelope"] for row in metrics),
                       "max_pressure_delta_m": max(row["max_pressure_delta_m"] for row in signatures),
                       "max_flow_delta_lps": max(row["max_flow_delta_lps"] for row in signatures),
                       "max_leak_delta_lps": max(row["leak_delta_lps"] for row in signatures)},
        "impacts": {"records": len(impacts), "zero_affected_rows": sum(row["affected_node_count"] == 0 for row in impacts),
                    "max_published_numeric_error": max(row["max_published_numeric_error"] for row in impacts),
                    "maximum_unexplained_feed_l": max(row["unexplained_reservoir_feed_litres"] for row in impacts),
                    "maximum_physical_litres_30min": max(row["physical_litres_30min"] for row in impacts),
                    "missing_readings_check": missing,
                    **{key: value for key, value in scenario_meta.items() if key != "minimum_pressure_all_example_nodes_m"}},
        "scenarios": {"minimum_pressure_m": min(row["minimum_head_m"] for row in examples),
                      "minimum_pressure_all_example_nodes_m": scenario_meta["minimum_pressure_all_example_nodes_m"],
                      "max_pdd_delivery_error_lps": max(row["max_pdd_delivery_error_lps"] for row in examples),
                      "max_balance_error_lps": max(row["max_balance_error_lps"] for row in examples)},
        "synthetic_stress": stress,
    }
    for name, rows in tables.items():
        write_csv(output / f"{name}.csv", rows)
    replay = [{"run": "healthy_refill", "step": step,
               "sensors": {key: round(value, 6) for key, value in sensors(solver.network, state).items()}}
              for step, state in enumerate(healthy)]
    (output / "healthy_baseline_recalculated.json").write_text(json.dumps(replay, indent=2, allow_nan=False) + "\n",
                                                               encoding="utf-8")
    (output / "SYNTHETIC_STRESS_REPLAY.json").write_text(json.dumps(stress_replay, indent=2, allow_nan=False) + "\n",
                                                        encoding="utf-8")
    (output / "validation_summary.json").write_text(json.dumps(summary, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    return not failed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("audit", "evaluation"))
    parser.add_argument("--bundle", type=Path, default=DEFAULT_BUNDLE)
    parser.add_argument("--sources", type=Path, help="Directory with the four source CSVs")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--private-root", type=Path, help="Dedicated evaluator root outside the repository")
    parser.add_argument("--workers", type=int, default=2)
    args = parser.parse_args()
    if args.workers < 1:
        parser.error("--workers must be positive")
    if args.mode == "audit" and args.sources is None:
        parser.error("audit requires --sources")
    if args.mode == "evaluation" and args.private_root is None:
        parser.error("evaluation requires --private-root")
    references = load_references()
    network, _, _ = build_city(references)
    solver = Solver(args.bundle / "healthy.inp", network)
    profiles = physical_leak_profiles(references, network.config["leak_reference_pressure_m"])
    if args.mode == "audit":
        return 0 if audit(solver, references, profiles, args.bundle, args.sources, args.output, args.workers) else 1
    if args.output.resolve().is_relative_to((TWIN / "output").resolve()):
        parser.error("Use an evaluation directory separate from earlier bundles")
    name, count, rows = write_evaluation(solver, profiles, args.output, args.private_root, args.workers)
    print(f"{name}: {count} new runs and {rows} public sensor samples", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
