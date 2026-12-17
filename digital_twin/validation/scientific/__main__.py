"""Run the scientific audit offline and export machine-readable comparisons and figures."""

import argparse
import csv
import json
from collections import Counter
from pathlib import Path

import wntr

from ...calibration import DISCHARGE_COEFFICIENT, physical_leak_profiles
from ...references import load_references
from ..__main__ import DEFAULT_BUNDLE
from ..baseline import read_csv, read_json
from .benchmark import benchmark_rows
from .figures import plot
from .hydraulic_checks import (city_equation_rows, comparison, mass_rows, orifice, reduced_head_fixture, solve,
                               tighten_epanet_convergence)
from .sensitivity import add_emitter, emitter_discharge, hydraulic_sweep, noise_sweep


HERE = Path(__file__).resolve().parent
KENGERI = DEFAULT_BUNDLE.with_name("bundle-69722e85118a")
LEAK_NODE = "BLR-E-J4"


def write_table(path, rows):
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=tuple(rows[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def representative_pipes(bundle, healthy_result):
    flow = healthy_result.link["flowrate"].loc[0]
    records = read_csv(bundle / "pipes.csv")
    groups = {kind: tuple(row["pipe_id"] for row in records if row["kind"] == kind)
              for kind in ("feed", "local", "local_loop", "interzone")}
    chosen = {kind: max(names, key=lambda name: abs(flow[name])) for kind, names in groups.items()}
    # Report a reverse-flow example to verify the reservoir-to-zone orientation convention.
    reverse = [name for name in groups["interzone"] if flow[name] < 0]
    if reverse:
        chosen["interzone"] = min(reverse, key=lambda name: flow[name])
    return {**chosen, "local_pipes": groups["local"]}


def numerical_diagnostics(inp, area):
    engine = "EPANET 2.2"
    model = wntr.network.WaterNetworkModel(str(inp))
    model.options.time.duration = 0
    tighten_epanet_convergence(model)
    add_emitter(model, engine, LEAK_NODE, area)
    result = solve(model, engine)
    head = result.node["pressure"].at[0, LEAK_NODE]
    leak = emitter_discharge(model, result, engine, LEAK_NODE)
    yield comparison("orifice discharge", "minor_service; tighter solver diagnostic", engine, 0, LEAK_NODE, "L/s",
                     orifice(area, DISCHARGE_COEFFICIENT, head) * 1000, leak * 1000, 5e-5, .001,
                     evidence="In-memory EPANET ACCURACY=1e-5 and FLOWCHANGE=1e-5 L/s; model inputs and test tolerance unchanged")
    yield from reduced_head_fixture(engine, 0, diagnostic=True)


def run(output):
    bundle = DEFAULT_BUNDLE
    profiles = physical_leak_profiles(load_references(), 30)
    healthy_inp = bundle / "healthy.inp"
    comparisons = []
    healthy = {}
    for engine in ("WNTR", "EPANET 2.2"):
        city_model = wntr.network.WaterNetworkModel(str(healthy_inp))
        assert city_model.options.hydraulic.headloss == "H-W"
        result = solve(city_model, engine)
        if len(result.node["pressure"]) != 13 or len(city_model.junction_name_list) != 45:
            raise ValueError("Unexpected citywide model dimensions")
        if not healthy:
            pipes = representative_pipes(bundle, result)
        healthy[engine] = result
        selected_pipes = {pipes[key] for key in ("feed", "local", "local_loop", "interzone")}
        comparisons.extend(mass_rows(city_model, result, "Bengaluru healthy", engine))
        comparisons.extend(city_equation_rows(city_model, result, selected_pipes, "Bengaluru healthy", engine))
        kengeri = wntr.network.WaterNetworkModel(str(KENGERI / "healthy.inp"))
        comparisons.extend(mass_rows(kengeri, solve(kengeri, engine), "Kengeri healthy", engine))
        for name in ("minor_service", "major"):
            leak_model = wntr.network.WaterNetworkModel(str(healthy_inp))
            area = profiles[name].area_m2
            add_emitter(leak_model, engine, LEAK_NODE, area)
            trial = solve(leak_model, engine)
            comparisons.extend(mass_rows(leak_model, trial, name, engine))
            comparisons.extend(city_equation_rows(leak_model, trial, selected_pipes, name, engine,
                                                  LEAK_NODE, area, DISCHARGE_COEFFICIENT))
        for pressure in (-1, 0, 4, 12, 16, 25):
            comparisons.extend(reduced_head_fixture(engine, pressure))
        print(f"{engine}: citywide, Kengeri, leak and reduced-pressure checks complete.", flush=True)
    comparisons.extend(benchmark_rows())
    print("Published EPA benchmark checked against both solvers.", flush=True)
    comparisons.extend(numerical_diagnostics(healthy_inp, profiles["minor_service"].area_m2))
    sensitivity = list(hydraulic_sweep(healthy_inp, pipes, LEAK_NODE, profiles["major"].area_m2))
    sensitivity.extend(noise_sweep(bundle, read_json(bundle / "manifest.json")["sensors"]))
    write_table(output / "hydraulic_comparison.csv", comparisons)
    write_table(output / "sensitivity_analysis.csv", sensitivity)
    plot(output, comparisons, sensitivity)

    pressures = healthy["WNTR"].node["pressure"].loc[:, city_model.junction_name_list]
    min_pressure, max_pressure = float(pressures.min().min()), float(pressures.max().max())
    velocities = healthy["WNTR"].link["velocity"].loc[:, city_model.pipe_name_list].abs()
    diameter = [pipe.diameter for _, pipe in city_model.pipes()]
    reynolds = velocities * diameter / 1e-6
    print(json.dumps({"hydraulic_tests": Counter(row["status"] for row in comparisons),
                      "sensitivity_tests": Counter(row["status"] for row in sensitivity),
                      "healthy_head_range_m": [min_pressure, max_pressure],
                      "healthy_velocity_range_m_s": [float(velocities.min().min()), float(velocities.max().max())],
                      "reynolds_below_2000": int((reynolds < 2000).sum().sum()),
                      "reynolds_ambiguous_2000_to_4000": int(((reynolds >= 2000) & (reynolds < 4000)).sum().sum()),
                      "reynolds_total": int(reynolds.size),
                      "largest_mass_closure_lps": max(row["absolute_error"] for row in comparisons
                                                      if row["test"] in {"network continuity", "junction continuity"}),
                      "representative_pipes": {key: val for key, val in pipes.items() if key != "local_pipes"},
                      "failed_test_groups": Counter(row["test"] for row in comparisons + sensitivity
                                                    if row["status"] == "FAIL")}, indent=2), flush=True)
    return int(any(row["status"] == "FAIL" for row in comparisons + sensitivity))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=HERE, help="Directory for the audit CSVs and PNGs")
    output = parser.parse_args().output.resolve()
    if any(output.is_relative_to(path) for path in (DEFAULT_BUNDLE.parent, HERE.parents[2] / "app")):
        parser.error("Use a separate validation output directory")
    output.mkdir(parents=True, exist_ok=True)
    raise SystemExit(run(output))


if __name__ == "__main__":
    main()
