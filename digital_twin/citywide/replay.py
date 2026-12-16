"""Publish city sensor IDs and project precomputed readings onto the original contract."""

import argparse
import random
from collections import defaultdict
from math import isfinite
from pathlib import Path

from ..datasets import FLOW_NOISE_SD_LPS, PRESSURE_NOISE_SD_M, rounded, write_replay
from ..scenarios import STEPS
from .geography import read_json


def sensor_vector(network, snapshot):
    return {sensor: snapshot.pipe_flow_lps[spec["pipe_id"]] if spec["kind"] == "flow"
            else snapshot.pressure_m[spec["node_id"]] for sensor, spec in network.sensors.items()}


def observations(network, run_id, snapshots, case):
    noise = None if case.noise_seed is None else random.Random(case.noise_seed)
    for step, snapshot in enumerate(snapshots):
        values = sensor_vector(network, snapshot)
        for sensor, spec in network.sensors.items():
            value = values[sensor]
            if noise is not None:
                value += noise.gauss(0, FLOW_NOISE_SD_LPS if spec["kind"] == "flow" else PRESSURE_NOISE_SD_M)
            if spec["kind"] == "flow":
                value = max(0, value)
            values[sensor] = None if sensor == case.missing_sensor(step) else rounded(value)
        yield {"run": run_id, "step": step, "sensors": values}


def validate_observations(rows, ids, count):
    runs = defaultdict(list)
    for row in rows:
        if row.keys() != {"run", "step", "sensors"} or row["sensors"].keys() != ids:
            raise ValueError("Citywide sample has incompatible keys or missing sensor IDs")
        if any(value is not None and not isfinite(value) for value in row["sensors"].values()):
            raise ValueError("Citywide sample has an invalid reading")
        runs[row["run"]].append(row["step"])
    if len(runs) != count or any(steps != list(STEPS) for steps in runs.values()):
        raise ValueError("Every citywide run needs exactly 13 ordered and unique steps")


def project_zone(rows, sensor_specs, zone):
    aliases = {spec["legacy_id"]: sensor for sensor, spec in sensor_specs.items() if spec["zone"] == zone}
    if set(aliases) != {"Q0", "P1", "P2", "P3"}:
        raise ValueError(f"Unknown or incomplete zone {zone}")
    return [{"run": row["run"], "step": row["step"], "flow_lps": row["sensors"][aliases["Q0"]],
             "head_m": [row["sensors"][aliases[sensor]] for sensor in ("P1", "P2", "P3")]}
            for row in rows]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", required=True, type=Path)
    parser.add_argument("--zone", required=True)
    parser.add_argument("--output-dir", required=True, type=Path)
    args = parser.parse_args()
    specs = read_json(args.bundle / "manifest.json")["sensors"]
    # The projector creates its own files and must not overwrite the native bundle.
    output = args.output_dir.resolve()
    bundle = args.bundle.resolve()
    if output.is_relative_to(bundle) or bundle.is_relative_to(output):
        parser.error("Choose a destination separate from the citywide bundle")
    output.mkdir(parents=True, exist_ok=True)
    for name in ("healthy_baseline", "normal_baseline", "example_runs", "blind_runs"):
        rows = project_zone(read_json(args.bundle / f"{name}.json"), specs, args.zone)
        write_replay(output, name, rows, len({row["run"] for row in rows}))
    print(f"Wrote Q0 / P1–P3 projection for {args.zone} to {output}")


if __name__ == "__main__":
    main()
