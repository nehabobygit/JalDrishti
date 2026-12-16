"""Generate shareable handoff datasets and a separately stored evaluator bundle."""

import csv
import json
import random
import secrets
import sys
from collections import Counter, defaultdict
from dataclasses import asdict, replace
from math import isfinite
from pathlib import Path
from tempfile import TemporaryDirectory

from .calibration import allocate_demand, physical_leak_profiles, sustained_loss
from .hydraulics import (
    DISCHARGE_COEFFICIENT, MINIMUM_PRESSURE_M, REQUIRED_PRESSURE_M, SERVICE_PRESSURE_M,
    simulate, validate_epanet,
)
from .impact import calculate_impact, newly_low_nodes
from .network import (
    PRESSURE_SENSORS, REPO, build_network, geography_manifest, landmarks_geojson, network_geojson,
)
from .references import REFERENCE_CSV, load_references
from .scenarios import (HEALTHY, LAST_STEP, NORMAL, SCORING_STEPS, STEP_SECONDS, STEPS, example_cases,
                        hidden_cases, use_reference_leak)


FLOW_NOISE_SD_LPS = 0.06
PRESSURE_NOISE_SD_M = 0.08
REPLAY_KEYS = {"run", "step", "flow_lps", "head_m"}
REPLAY_COLUMNS = ("run", "step", "flow_lps", "P1_head_m", "P2_head_m", "P3_head_m")
DEFAULT_OUTPUT = REPO / "digital_twin" / "output"
EXPECTED_BLIND_GROUPS = {"normal": 2, "demand_only": 3, "gradual": 3, "sudden": 2, "offline": 2}
CANDIDATE_OPENINGS_M2 = (("small", 0.00009), ("medium", 0.00065), ("severe", 0.00235))


def write_json(path, data):
    path.write_text(json.dumps(data, indent=2, allow_nan=False, ensure_ascii=False) + "\n", encoding="utf-8")


def write_csv(path, columns, rows):
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)


def write_table(path, rows):
    write_csv(path, tuple(rows[0]), rows)


def rounded(value):
    return round(value, 6)


def readings(network, run_id, snapshots, scenario):
    noise = None if scenario.noise_seed is None else random.Random(scenario.noise_seed)
    rows = []
    for step, snapshot in enumerate(snapshots):
        flow = snapshot.flow_lps
        if noise is not None:
            flow = max(0.0, flow + noise.gauss(0.0, FLOW_NOISE_SD_LPS))
        heads = []
        for sensor in PRESSURE_SENSORS:
            pressure = snapshot.pressure_m[network.sensors[sensor]["node_id"]]
            if noise is not None:
                pressure += noise.gauss(0.0, PRESSURE_NOISE_SD_M)
            heads.append(None if scenario.missing_sensor(step) == sensor else rounded(pressure))
        rows.append({"run": run_id, "step": step, "flow_lps": rounded(flow), "head_m": heads})
    return rows


def validate_replay(rows, count):
    by_run = defaultdict(list)
    for row in rows:
        if row.keys() != REPLAY_KEYS or len(row["head_m"]) != len(PRESSURE_SENSORS):
            raise ValueError("Replay sample does not match the JalDrishti handoff")
        if not isfinite(row["flow_lps"]) or row["flow_lps"] < 0 or not all(
            head is None or isfinite(head) for head in row["head_m"]
        ):
            raise ValueError("Invalid replay sample")
        by_run[row["run"]].append(row["step"])
    if len(by_run) != count or any(steps != list(STEPS) for steps in by_run.values()):
        raise ValueError("Replay data needs thirteen ordered, unique steps per run")


def write_replay(directory, stem, rows, count):
    validate_replay(rows, count)
    write_json(directory / f"{stem}.json", rows)
    write_csv(directory / f"{stem}.csv", REPLAY_COLUMNS, (
        {"run": row["run"], "step": row["step"], "flow_lps": row["flow_lps"],
         **dict(zip(REPLAY_COLUMNS[3:], row["head_m"], strict=True))}
        for row in rows
    ))


def write_network(directory, network):
    write_table(directory / "nodes.csv", [
        {"node_id": name, "kind": node["kind"], "zone": node["zone"], "longitude": node["at"][0],
         "latitude": node["at"][1], "elevation_m": node["elevation_m"],
         "base_demand_lps": node["base_demand_lps"], "source_head_m": node.get("source_head_m"),
         "simulated": True}
        for name, node in network.graph.nodes(data=True)
    ])
    write_table(directory / "pipes.csv", [
        {"pipe_id": pipe["pipe_id"], "from_node": start, "to_node": end, "zone": pipe["zone"],
         "length_m": rounded(pipe["length_m"]), "diameter_m": pipe["diameter_m"],
         "roughness_hw": pipe["roughness_hw"], "simulated": True}
        for start, end, pipe in network.graph.edges(data=True)
    ])
    write_table(directory / "sensors.csv", [
        {"sensor_id": sensor, "node_id": spec["node_id"], "quantity": spec["quantity"], "unit": spec["unit"],
         "longitude": network.graph.nodes[spec["node_id"]]["at"][0],
         "latitude": network.graph.nodes[spec["node_id"]]["at"][1],
         "pipe_ids": "|".join(spec["pipe_ids"]), "simulated": True}
        for sensor, spec in network.sensors.items()
    ])
    write_json(directory / "network.geojson", network_geojson(network))
    write_json(directory / "landmarks.geojson", landmarks_geojson(network))
    write_json(directory / "geography.json", geography_manifest(network))


def model_heads(snapshots, **identity):
    return [
        {**identity, "step": step, "node_id": node, "pressure_head_m": rounded(pressure)}
        for step, snap in enumerate(snapshots) for node, pressure in snap.pressure_m.items()
    ]


def signal_vector(network, healthy, changed):
    return (changed.flow_lps - healthy.flow_lps, *(
        healthy.pressure_m[network.sensors[sensor]["node_id"]]
        - changed.pressure_m[network.sensors[sensor]["node_id"]] for sensor in PRESSURE_SENSORS
    ))


def noise_score(deltas):
    scales = (FLOW_NOISE_SD_LPS, *(PRESSURE_NOISE_SD_M for _ in PRESSURE_SENSORS))
    return max(abs(delta) / scale for delta, scale in zip(deltas, scales, strict=True))


def write_candidates(directory, network, baseline, profiles):
    signatures = []
    node_heads = []
    sensitivity = []
    options = [(name, area, None) for name, area in CANDIDATE_OPENINGS_M2]
    if profiles:
        options.extend((name, profile.area_m2, profile) for name, profile in profiles.items())
        demand_shift = simulate(network, replace(HEALTHY, base_scale=1.05))
    for node in network.unmonitored:
        zone = network.graph.nodes[node]["zone"]
        for name, area, profile in options:
            candidate_id = f"cand-{node}-{name}"
            scenario = replace(HEALTHY, leak_node=node, leak_area_m2=area, leak_start=0,
                               leak_basis="synthetic_stress")
            if profile is not None:
                scenario = use_reference_leak(scenario, profile)
            snapshots = simulate(network, scenario)
            deltas = [signal_vector(network, expected, candidate)
                      for expected, candidate in zip(baseline, snapshots, strict=True)]
            for step, expected, candidate in zip(STEPS, baseline, snapshots, strict=True):
                signature = {
                    "candidate_id": candidate_id, "zone": zone, "node_id": node, "leak_area_m2": area,
                    "step": step, "delta_flow_lps": rounded(candidate.flow_lps - expected.flow_lps),
                }
                for sensor, delta in zip(PRESSURE_SENSORS, deltas[step][1:], strict=True):
                    signature[f"delta_{sensor.lower()}_m"] = rounded(delta)
                signature.update(leak_basis=scenario.leak_basis, severity=profile.severity if profile else name,
                                 nominal_leak_lps=scenario.nominal_leak_lps)
                signatures.append(signature)
            node_heads.extend(model_heads(snapshots, candidate_id=candidate_id))
            if profile is not None:
                step = max(SCORING_STEPS, key=lambda i: noise_score(deltas[i]))
                signal = noise_score(deltas[step])
                demand_signal = noise_score(signal_vector(network, baseline[step], demand_shift[step]))
                sensitivity.append({"candidate_id": candidate_id, "profile": profile.name, "severity": profile.severity,
                                    "zone": zone, "node_id": node, "peak_step": step,
                                    "delta_flow_lps": rounded(deltas[step][0]),
                                    "max_abs_pressure_delta_m": rounded(max(map(abs, deltas[step][1:]))),
                                    "peak_signal_sensor_sd": rounded(signal),
                                    "same_step_5pct_legitimate_demand_sensor_sd": rounded(demand_signal),
                                    "exceeds_3sd_heuristic": signal > 3,
                                    "exceeds_5pct_demand_signal": signal > demand_signal})
    write_table(directory / "pressure_signatures.csv", signatures)
    write_table(directory / "candidate_node_heads.csv", node_heads)
    if sensitivity:
        write_table(directory / "leak_detectability.csv", sensitivity)


def water_loss(snapshots, cost):
    rate = sum(sum(snapshots[step].leak_lps.values()) for step in SCORING_STEPS) / len(SCORING_STEPS)
    litres = rate * len(SCORING_STEPS) * STEP_SECONDS
    return {"physical_litres_30min": rounded(litres), "physical_cost_inr_30min": rounded(litres / 1000 * cost),
            **{key: rounded(value) for key, value in sustained_loss(rate, cost).items()}}


def write_examples(directory, network, baseline, profiles, cost):
    samples = []
    impacts = []
    losses = []
    cases = example_cases(network, profiles)
    step_minutes = STEP_SECONDS // 60
    healthy_flow = {step: snap.flow_lps for step, snap in enumerate(baseline)}
    healthy_heads = {step: snap.pressure_m for step, snap in enumerate(baseline)}
    for run_id, scenario in cases.items():
        snapshots = simulate(network, scenario)
        samples.extend(readings(network, run_id, snapshots, scenario))
        observed_flow = {step: snap.flow_lps for step, snap in enumerate(snapshots)}
        candidate_heads = {step: snap.pressure_m for step, snap in enumerate(snapshots)}
        impact = calculate_impact(observed_flow, healthy_flow, healthy_heads, candidate_heads, SCORING_STEPS)
        impacts.append({
            "run": run_id, "scoring_start_min": SCORING_STEPS.start * step_minutes,
            "scoring_end_min": SCORING_STEPS.stop * step_minutes,
            "unexplained_litres": rounded(impact.unexplained_litres), "affected_node_count": len(impact.affected_nodes),
            "affected_nodes": "|".join(impact.affected_nodes), "valid_flow_intervals": impact.valid_flow_intervals,
            "valid_service_intervals": impact.valid_service_intervals,
            "flow_gap_steps": "|".join(map(str, impact.flow_gap_steps)),
            "pressure_gap_steps": "|".join(map(str, impact.pressure_gap_steps)),
        })
        if cost is not None:
            losses.append({"run": run_id, "leak_basis": scenario.leak_basis,
                           "leak_profile": scenario.leak_profile, "reference_cost_inr_per_kl": cost,
                           **water_loss(snapshots, cost)})
    write_replay(directory, "example_runs", samples, len(cases))
    write_table(directory / "example_scenarios.csv", [
        {"run": run_id, "scenario": case.kind, "offline_sensor": case.offline_sensor,
         "leak_basis": case.leak_basis, "leak_profile": case.leak_profile, "nominal_leak_lps": case.nominal_leak_lps}
        for run_id, case in cases.items()
    ])
    write_table(directory / "example_impact.csv", impacts)
    if losses:
        write_table(directory / "example_physical_water_loss.csv", losses)


def blind_group(case):
    if case.offline_sensor:
        return "offline"
    if case.kind in {"refill", "consumption_spike"}:
        return "demand_only"
    return case.kind


def write_blind(public, private, network, profiles, cost):
    seed = secrets.randbits(128)
    cases = hidden_cases(network, random.Random(seed), profiles)
    if Counter(map(blind_group, cases.values())) != EXPECTED_BLIND_GROUPS or sum(
        bool(case.leak_node) for case in cases.values()
    ) != 6:
        raise ValueError("Blind pack must contain the planned twelve runs and six leaks")
    observations = []
    truth = []
    for run_id, case in cases.items():
        snapshots = simulate(network, case)
        observations.extend(readings(network, run_id, snapshots, case))
        affected = set()
        if case.leak_node:
            no_leak = simulate(network, replace(case, leak_node="", leak_area_m2=0.0))
            for step in SCORING_STEPS:
                affected.update(newly_low_nodes(no_leak[step].pressure_m, snapshots[step].pressure_m))
        leak_lps = [snap.leak_lps.get(case.leak_node, 0.0) for snap in snapshots]
        truth.append({
            "run": run_id, "evaluation_group": blind_group(case), "scenario": case.kind,
            "is_leak": bool(case.leak_node), "leak_node": case.leak_node,
            "zone": network.graph.nodes[case.leak_node]["zone"] if case.leak_node else "",
            "onset_step": case.leak_start if case.leak_node else None,
            "offline_sensor": case.offline_sensor, "offline_start_step": case.offline_start if case.offline_sensor else None,
            "scoring_start_step": SCORING_STEPS.start, "scoring_stop_step_exclusive": SCORING_STEPS.stop,
            "true_litres_30min": rounded(sum(leak_lps[step] for step in SCORING_STEPS) * STEP_SECONDS),
            "true_litres_60min": rounded(sum(leak_lps[:LAST_STEP]) * STEP_SECONDS),
            "true_affected_node_count_30min": len(affected), "true_affected_nodes_30min": "|".join(sorted(affected)),
            "leak_basis": case.leak_basis, "leak_profile": case.leak_profile, "nominal_leak_lps": case.nominal_leak_lps,
            **(water_loss(snapshots, cost) if cost is not None else {}),
        })
    write_replay(public, "blind_runs", observations, 12)
    write_table(private / "truth.csv", truth)
    write_json(private / "private_scenarios.json", {
        "seed": str(seed), "scenarios": {run_id: asdict(case) for run_id, case in cases.items()},
    })


def validate_directories(output_dir, truth_dir):
    public = Path(output_dir).resolve()
    private = Path(truth_dir).resolve()
    if private.is_relative_to(REPO) or REPO.is_relative_to(private):
        raise ValueError("Choose an evaluator directory outside, and separate from, the repository")
    if public.is_relative_to(private) or private.is_relative_to(public):
        raise ValueError("The dataset output and evaluator directories must be separate")
    if public.is_relative_to(REPO / "app") or public.is_relative_to(REPO / ".git"):
        raise ValueError("Place generated outputs outside the frontend and Git internals")
    return public, private


def write_comparison(directory, previous, network):
    def read_json(path):
        return json.loads(path.read_text(encoding="utf-8"))

    def csv_rows(path):
        with path.open(encoding="utf-8", newline="") as stream:
            return list(csv.DictReader(stream))

    identity_fields = ("sensor_id", "node_id", "longitude", "latitude")
    before_sensors = [{key: row[key] for key in identity_fields} for row in csv_rows(previous / "sensors.csv")]
    after_sensors = [{key: row[key] for key in identity_fields} for row in csv_rows(directory / "sensors.csv")]
    if before_sensors != after_sensors:
        raise ValueError("Comparison requires matching sensor IDs, nodes and coordinates")
    rows = []
    for filename in ("normal_baseline.json", "healthy_baseline.json", "example_runs.json"):
        old = {(row["run"], row["step"]): row for row in read_json(previous / filename)}
        for after in read_json(directory / filename):
            before = old.get((after["run"], after["step"]))
            if before:
                rows.append({"run": after["run"], "step": after["step"], "before": before, "after": after,
                             "delta_flow_lps": rounded(after["flow_lps"] - before["flow_lps"]),
                             "delta_head_m": [None if a is None or b is None else rounded(a - b)
                                              for a, b in zip(after["head_m"], before["head_m"], strict=True)]})
    old_impact = {row["run"]: row for row in csv_rows(previous / "example_impact.csv")}
    impacts = []
    for new in csv_rows(directory / "example_impact.csv"):
        old = old_impact.get(new["run"])
        if old and all(old[key] == new[key] for key in ("scoring_start_min", "scoring_end_min")):
            impacts.append({"run": new["run"], "before_unexplained_litres": float(old["unexplained_litres"]),
                            "after_unexplained_litres": float(new["unexplained_litres"]),
                            "before_affected_nodes": old["affected_nodes"], "after_affected_nodes": new["affected_nodes"]})
    write_json(directory / "comparison.json", {"previous_bundle": previous.name, "site": network.site["area"],
                                                "matching_samples": rows, "matching_example_impacts": impacts})


def generate(output_dir, truth_dir, *, site_path=None, profile="bengaluru", reference_path=REFERENCE_CSV,
             compare_bundle=None):
    output_root, truth_root = validate_directories(output_dir, truth_dir)
    if profile not in {"bengaluru", "legacy"}:
        raise ValueError(f"Unknown simulation profile: {profile}")
    references = load_references(reference_path) if profile == "bengaluru" else None
    output_root.mkdir(parents=True, exist_ok=True)
    truth_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    bundle = f"bundle-{secrets.token_hex(6)}"
    with TemporaryDirectory(prefix=".build-", dir=output_root) as work, \
            TemporaryDirectory(prefix=".build-", dir=truth_root) as private_work:
        public = Path(work) / "bundle"
        private = Path(private_work) / "bundle"
        public.mkdir()
        private.mkdir(mode=0o700)
        network = build_network() if site_path is None else build_network(site_path)
        profiles = None
        cost = None
        if references is not None:
            demands, assumptions = allocate_demand(network, references)
            cost_row = references.require("system", "Average cost of water", "average_cost", "INR/kL")
            nrw_row = references.require("consumption", "NRW%", "non_revenue_water", "%")
            cost = float(cost_row.value)
            profiles = physical_leak_profiles(references, network.site["demand_profile"]["leak_reference_pressure_m"])
            write_json(public / "reference_audit.json", references.document())
            write_table(public / "demand_allocation.csv", demands)
            write_json(public / "model_assumptions.json", {
                "demand": assumptions, "water_cost_reference": cost_row.document(),
                "nrw_context_only": nrw_row.document(), "synthetic_stress_openings_m2": dict(CANDIDATE_OPENINGS_M2),
                "physical_leak_profiles": [item.document(cost) for item in profiles.values()],
                "billing_usage_rows_excluded": [row.document() for row in references.observations
                                                if row.dataset == "case_study" and "Billing" in row.note],
                "assumed_sensor_noise_sd": {"Q0_lps": FLOW_NOISE_SD_LPS, "pressure_head_m": PRESSURE_NOISE_SD_M},
                "cost_basis": "Reference average water cost times physical WNTR discharge. Hourly and daily rates "
                              "extrapolate the scoring-window mean with continuous supply and unchanged discharge.",
            })
        write_network(public, network)

        baseline = simulate(network, HEALTHY)
        normal = simulate(network, NORMAL)
        validation = validate_epanet(network, baseline, public / "healthy.inp")
        write_json(public / "validation.json", validation)
        write_replay(public, "healthy_baseline", readings(network, "healthy", baseline, HEALTHY), 1)
        write_replay(public, "normal_baseline", readings(network, "normal", normal, NORMAL), 1)
        write_table(public / "healthy_node_heads.csv", model_heads(baseline))
        write_table(public / "healthy_pipe_flows.csv", [
            {"step": step, "pipe_id": pipe, "flow_lps": rounded(flow)}
            for step, snap in enumerate(baseline) for pipe, flow in snap.pipe_flow_lps.items()
        ])
        write_candidates(public, network, baseline, profiles)
        write_examples(public, network, baseline, profiles, cost)
        write_blind(public, private, network, profiles, cost)
        if compare_bundle is not None:
            write_comparison(public, Path(compare_bundle), network)

        write_json(public / "manifest.json", {
            "schema_version": 1, "bundle": bundle, "simulated": True, "profile": profile,
            "site_id": network.site["site_id"], "reference_sha256": references.sha256 if references else None,
            "python_version": sys.version.split()[0], "sample_seconds": STEP_SECONDS, "steps": list(STEPS),
            "flow_sensor": "Q0", "flow_unit": "L/s", "pressure_order": list(PRESSURE_SENSORS),
            "pressure_unit": "m of gauge pressure head", "pressure_demand_model": "PDD",
            "pressure_minimum_m": MINIMUM_PRESSURE_M, "pressure_required_m": REQUIRED_PRESSURE_M,
            "service_threshold_m": SERVICE_PRESSURE_M, "leak_discharge_coefficient": DISCHARGE_COEFFICIENT,
            "blind_run_count": 12, "scoring_start_step": SCORING_STEPS.start,
            "scoring_stop_step_exclusive": SCORING_STEPS.stop,
            "files": sorted(["manifest.json", *(path.name for path in public.iterdir())]),
        })
        # Publish the private key first. A visible public bundle always has a matching evaluator bundle.
        private.rename(truth_root / bundle)
        public.rename(output_root / bundle)
    return output_root / bundle, truth_root / bundle
