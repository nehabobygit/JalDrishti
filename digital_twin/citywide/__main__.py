"""Precompute the Bengaluru citywide hydraulic datasets from the offline cache."""

import argparse
import random
import secrets
from collections import Counter
from dataclasses import asdict, replace
from pathlib import Path
from tempfile import TemporaryDirectory

from ..calibration import physical_leak_profiles
from ..datasets import (DEFAULT_OUTPUT, FLOW_NOISE_SD_LPS, PRESSURE_NOISE_SD_M, model_heads, rounded,
                        validate_directories, water_loss, write_json, write_table)
from ..hydraulics import MASS_BALANCE_TOLERANCE_LPS, SERVICE_PRESSURE_M, validate_epanet
from ..impact import calculate_impact, newly_low_nodes
from ..references import REFERENCE_CSV, load_references
from ..scenarios import HEALTHY, LAST_STEP, NORMAL, SCORING_STEPS, STEPS, STEP_SECONDS, use_reference_leak
from .events import blind_cases, examples
from .geography import CACHE, CONFIG, read_json, save_json
from .model import build_city, coverage, pipe_features, road_features, simulate_city
from .replay import observations, sensor_vector, validate_observations


KENGERI_COMPARISON = DEFAULT_OUTPUT / "bundle-69722e85118a"
DISTANCE_FLAG_M = 1800


def network_balance(network, snapshot):
    net = dict.fromkeys(network.junctions, 0.0)
    for start, end, pipe in network.graph.edges(data=True):
        flow = snapshot.pipe_flow_lps[pipe["pipe_id"]]
        if start in net:
            net[start] -= flow
        if end in net:
            net[end] += flow
    return max(abs(flow - snapshot.delivered_lps[node] - snapshot.leak_lps.get(node, 0)) for node, flow in net.items())


def zone_balance(network, snapshot, zone):
    nodes = set(network.junctions_in(zone))
    net_supply = sum(snapshot.pipe_flow_lps[pipe["pipe_id"]] * (int(end in nodes) - int(start in nodes))
                     for start, end, pipe in network.graph.edges(data=True))
    return abs(net_supply - sum(snapshot.delivered_lps[node] + snapshot.leak_lps.get(node, 0) for node in nodes))


def write_spatial(directory, network, allocations):
    graph = network.graph
    write_table(directory / "nodes.csv", [
        {"node_id": node, "kind": data["kind"], "zone": data["zone"], "longitude": data["at"][0],
         "latitude": data["at"][1], "elevation_m": data["elevation_m"], "base_demand_lps": data["base_demand_lps"],
         "source_head_m": data.get("source_head_m"), "osm_reference_node": data.get("osm_node"), "simulated": True}
        for node, data in graph.nodes(data=True)
    ])
    write_table(directory / "pipes.csv", [
        {"pipe_id": pipe["pipe_id"], "from_node": start, "to_node": end, "length_m": pipe["length_m"],
         "diameter_m": pipe["diameter_m"], "roughness_hw": pipe["roughness_hw"], "kind": pipe["kind"], "simulated": True}
        for start, end, pipe in graph.edges(data=True)
    ])
    write_table(directory / "sensors.csv", [
        {"sensor_id": sensor, **{key: value for key, value in spec.items() if key != "at"}, "longitude": spec["at"][0],
         "latitude": spec["at"][1], "simulated": True} for sensor, spec in network.sensors.items()
    ])
    write_table(directory / "demand_allocation.csv", [
        {"zone": graph.nodes[row["node_id"]]["zone"], **row} for row in allocations
    ])
    write_table(directory / "sensor_coverage.csv", coverage(network, DISTANCE_FLAG_M))
    save_json(directory / "boundary.geojson", network.boundary)
    save_json(directory / "road_corridors.geojson", road_features(network))
    save_json(directory / "network.geojson", pipe_features(network))
    write_json(directory / "geography.json", network.corridors["provenance"])


def zone_impacts(network, run, baseline, changed, cost, case):
    losses = water_loss(changed, cost)
    target = network.graph.nodes[case.leak_node]["zone"] if case.leak_node else ""
    for zone in network.zones:
        pipe = network.sensors[network.sensors_in(zone)[0]]["pipe_id"]
        nodes = network.junctions_in(zone)
        heads = [{step: {node: snap.pressure_m[node] for node in nodes} for step, snap in enumerate(series)}
                 for series in (baseline, changed)]
        observed = {step: snap.pipe_flow_lps[pipe] for step, snap in enumerate(changed)}
        expected = {step: snap.pipe_flow_lps[pipe] for step, snap in enumerate(baseline)}
        impact = calculate_impact(observed, expected, *heads, SCORING_STEPS)
        yield {"run": run, "zone": zone, "unexplained_reservoir_feed_litres": rounded(impact.unexplained_litres),
               "affected_node_count": len(impact.affected_nodes), "affected_nodes": "|".join(impact.affected_nodes),
               **{key: value if target == zone else 0 for key, value in losses.items()}}


def write_signatures(directory, network, profiles, baseline, solve):
    signatures = []
    detectability = []
    candidate_heads = []
    base = [sensor_vector(network, snap) for snap in baseline]
    for zone in network.zones:
        for node in network.unmonitored_in(zone):
            for name, profile in profiles.items():
                case = use_reference_leak(replace(HEALTHY, kind="sudden", leak_node=node, leak_start=0), profile)
                candidate = f"{node}-{name}"
                snapshots = solve(case)
                candidate_heads.extend(model_heads(snapshots, candidate_id=candidate))
                local_peak = city_peak = 0.0
                for step, snapshot in enumerate(snapshots):
                    current = sensor_vector(network, snapshot)
                    diffs = {sensor: (current[sensor] - base[step][sensor]) * (1 if spec["kind"] == "flow" else -1)
                             for sensor, spec in network.sensors.items()}
                    signatures.append({"candidate_id": candidate, "zone": zone, "node_id": node, "profile": name,
                                       "severity": profile.severity, "step": step, "leak_lps": rounded(snapshot.leak_lps[node]),
                                       **{sensor: rounded(value) for sensor, value in diffs.items()}})
                    if step in SCORING_STEPS:
                        scores = {sensor: abs(value) / (FLOW_NOISE_SD_LPS if network.sensors[sensor]["kind"] == "flow"
                                                       else PRESSURE_NOISE_SD_M) for sensor, value in diffs.items()}
                        local_peak = max(local_peak, *(scores[sensor] for sensor in network.sensors_in(zone)))
                        city_peak = max(city_peak, *scores.values())
                detectability.append({"candidate_id": candidate, "zone": zone, "node_id": node, "profile": name,
                                      "zone_peak_sensor_sd": rounded(local_peak), "city_peak_sensor_sd": rounded(city_peak),
                                      "below_city_3sd_heuristic": city_peak < 3})
    write_table(directory / "pressure_signatures.csv", signatures)
    write_table(directory / "candidate_node_heads.csv", candidate_heads)
    write_table(directory / "leak_sensor_sensitivity.csv", detectability)


def write_blind(public, private, network, profiles, cost, solve):
    seed = secrets.randbits(128)
    cases = blind_cases(network, profiles, random.Random(seed))
    rows = []
    truth = []
    for run, zone, case in cases:
        result = solve(case)
        rows.extend(observations(network, run, result, case))
        affected = set()
        if case.leak_node:
            no_leak = solve(replace(case, leak_node="", leak_area_m2=0))
            for step in SCORING_STEPS:
                affected.update(newly_low_nodes(no_leak[step].pressure_m, result[step].pressure_m))
        truth.append({"run": run, "scenario": case.kind, "target_zone": zone, "is_leak": bool(case.leak_node),
                      "leak_node": case.leak_node, "leak_profile": case.leak_profile,
                      "onset_step": case.leak_start if case.leak_node else None, "offline_sensor": case.offline_sensor,
                      "offline_start_step": case.offline_start if case.offline_sensor else None,
                      "true_affected_node_count_30min": len(affected), "true_affected_nodes_30min": "|".join(sorted(affected)),
                      "true_litres_60min": rounded(sum(sum(snap.leak_lps.values()) for snap in result[:LAST_STEP]) * STEP_SECONDS),
                      **water_loss(result, cost)})
    validate_observations(rows, network.sensors.keys(), len(cases))
    save_json(public / "blind_runs.json", rows)
    write_table(private / "truth.csv", truth)
    write_json(private / "private_scenarios.json", {"seed": str(seed), "scenarios": {
        run: {"scope": scope, **asdict(case)} for run, scope, case in cases
    }})


def write_comparison(directory, previous, city, validation):
    import csv

    def count_rows(name):
        with (previous / name).open(encoding="utf-8", newline="") as stream:
            return sum(1 for _ in csv.DictReader(stream))

    old = read_json(previous / "validation.json")
    previous_counts = {"zones": 3, "reservoirs": 1, "junctions": count_rows("nodes.csv") - 1,
                       "pipelines": count_rows("pipes.csv"), "sensors": count_rows("sensors.csv")}
    write_json(directory / "kengeri_comparison.json", {
        "note": "Different simulated service footprints and source-head assumptions. Flow ratios express model scale.",
        "kengeri_bundle": previous.name,
        "kengeri": {**previous_counts, "normal_inlet_lps": read_json(previous / "normal_baseline.json")[0]["flow_lps"],
                    "minimum_healthy_pressure_m": old["minimum_healthy_pressure_m"],
                    "epanet_max_pressure_difference_m": old["max_pressure_difference_m"]},
        "citywide": {**city, "minimum_healthy_pressure_m": validation["minimum_healthy_pressure_m"],
                     "epanet_max_pressure_difference_m": validation["max_pressure_difference_m"]},
    })


def generate_city(output_dir, truth_dir, *, cache=CACHE, config=CONFIG, reference_csv=REFERENCE_CSV,
                  compare=KENGERI_COMPARISON):
    out, truth = validate_directories(output_dir, truth_dir)
    references = load_references(reference_csv)
    network, allocations, demand = build_city(references, cache, config)
    profiles = physical_leak_profiles(references, network.config["leak_reference_pressure_m"])
    cost_row = references.require("system", "Average cost of water", "average_cost", "INR/kL")
    cost = float(cost_row.value)
    states = {}

    def solve(case):
        return simulate_city(network, case, state_cache=states)

    out.mkdir(parents=True, exist_ok=True)
    truth.mkdir(parents=True, mode=0o700, exist_ok=True)
    name = f"citywide-{secrets.token_hex(6)}"
    with TemporaryDirectory(prefix=".build-", dir=out) as work, TemporaryDirectory(prefix=".build-", dir=truth) as answers:
        public, private = Path(work) / name, Path(answers) / name
        public.mkdir()
        private.mkdir(mode=0o700)
        write_spatial(public, network, allocations)
        baseline, normal = solve(HEALTHY), solve(NORMAL)
        validation = validate_epanet(network, baseline, public / "healthy.inp")
        write_table(public / "healthy_node_heads.csv", model_heads(baseline))
        for stem, series, case in (("healthy_baseline", baseline, HEALTHY), ("normal_baseline", normal, NORMAL)):
            rows = list(observations(network, case.kind, series, case))
            validate_observations(rows, network.sensors.keys(), 1)
            save_json(public / f"{stem}.json", rows)
        print("Validated the healthy network with EPANET 2.2", flush=True)

        public_examples = examples(network, profiles)
        example_rows = []
        impacts = []
        for run, zone, case in public_examples:
            changed = solve(case)
            example_rows.extend(observations(network, run, changed, case))
            impacts.extend(zone_impacts(network, run, baseline, changed, cost, case))
        validate_observations(example_rows, network.sensors.keys(), len(public_examples))
        save_json(public / "example_runs.json", example_rows)
        write_table(public / "example_scenarios.csv", [
            {"run": run, "target_zone": zone or "citywide", "scenario": case.kind, "leak_profile": case.leak_profile,
             "offline_sensor": case.offline_sensor} for run, zone, case in public_examples
        ])
        write_table(public / "zone_impact.csv", impacts)
        write_signatures(public, network, profiles, baseline, solve)
        print("Exported citywide example scenarios, candidate signatures and zone impacts", flush=True)
        write_blind(public, private, network, profiles, cost, solve)
        graph = network.graph
        stats = {"zones": len(network.zones), "reservoirs": len(network.reservoir_ids), "junctions": len(network.junctions),
                 "pipelines": graph.number_of_edges(), "sensors": len(network.sensors),
                 "pressure_sensors": len(network.sensors) - len(network.inlet_pipe_ids), "flow_sensors": len(network.inlet_pipe_ids),
                 "normal_inlet_lps": normal[0].flow_lps, "pipeline_types": dict(Counter(pipe["kind"] for _, _, pipe in graph.edges(data=True)))}
        validation.update(
            max_healthy_pressure_m=max(max(step.pressure_m.values()) for step in baseline), unique_wntr_states=len(states),
            minimum_scenario_pressure_m=min(min(snap.pressure_m.values()) for snap in states.values()),
            maximum_scenario_pressure_m=max(max(snap.pressure_m.values()) for snap in states.values()),
            max_wntr_network_balance_error_lps=max(snap.balance_error_lps for snap in states.values()),
            max_wntr_junction_balance_error_lps=max(network_balance(network, snap) for snap in states.values()),
            max_wntr_zone_balance_error_lps=max(zone_balance(network, snap, zone) for snap in states.values() for zone in network.zones),
        )
        if max(validation[key] for key in ("max_wntr_junction_balance_error_lps", "max_wntr_zone_balance_error_lps")) > MASS_BALANCE_TOLERANCE_LPS:
            raise ValueError("Citywide hydraulic balance exceeded tolerance")
        if not SERVICE_PRESSURE_M <= validation["minimum_healthy_pressure_m"] <= validation["max_healthy_pressure_m"] <= 85:
            raise ValueError("Citywide healthy pressure is outside the model's 12–85 m range")
        write_json(public / "validation.json", validation)
        write_json(public / "model_assumptions.json", {
            "city_config": network.config, "demand": demand, "physical_leak_profiles": [item.document(cost) for item in profiles.values()],
            "wntr_solver": "Default Hazen–Williams equation, Newton backtracking starts after two iterations",
            "water_cost_reference": cost_row.document(), "reference_sha256": references.sha256,
            "coverage_distance_flag_m": DISTANCE_FLAG_M, "pressure_noise_sd_m": PRESSURE_NOISE_SD_M,
            "flow_noise_sd_lps": FLOW_NOISE_SD_LPS, "impact_scope": "30-minute window, steps 4–9. Reservoir-feed residual "
            "and physical loss are separate. Hour/day cost extrapolates physical flow at steady pressure and continuous supply.",
        })
        if compare is not None:
            write_comparison(public, compare, stats, validation)
        write_json(public / "manifest.json", {
            "bundle": name, "schema_version": 1, "scope": "bengaluru_citywide_representative", "simulated": True,
            "boundary_osm_relation": network.config["boundary_relation"], "sample_seconds": STEP_SECONDS,
            "steps": list(STEPS), "stats": stats, "sensors": network.sensors, "zones": network.config["zones"],
            "example_run_count": len(public_examples), "blind_run_count": 12,
            "node_head_export_engine": "WNTR",
            "files": sorted(["manifest.json", *(file.name for file in public.iterdir())]),
        })
        private.rename(truth / name)
        public.rename(out / name)
    return out / name, truth / name


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--truth-dir", type=Path, required=True)
    parser.add_argument("--cache-dir", type=Path, default=CACHE)
    parser.add_argument("--config", type=Path, default=CONFIG)
    parser.add_argument("--reference-csv", type=Path, default=REFERENCE_CSV)
    parser.add_argument("--compare-kengeri", type=Path, default=KENGERI_COMPARISON)
    args = parser.parse_args()
    public, private = generate_city(args.output_dir, args.truth_dir, cache=args.cache_dir, config=args.config,
                                    reference_csv=args.reference_csv, compare=args.compare_kengeri)
    print(f"Shareable bundle: {public}\nEvaluator-only bundle: {private}", flush=True)


if __name__ == "__main__":
    main()
