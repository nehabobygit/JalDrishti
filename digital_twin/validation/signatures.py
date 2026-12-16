"""Re-solve each candidate and check the entire published sensor matrix."""

import csv
from concurrent.futures import ProcessPoolExecutor
from itertools import combinations

import numpy as np

from ..datasets import FLOW_NOISE_SD_LPS, PRESSURE_NOISE_SD_M
from ..scenarios import SCORING_STEPS, STEPS, STEP_SECONDS
from .baseline import EXPORT_TOL, read_json
from .hydraulics import max_balance, sensors


IDENTITY_FIELDS = ("candidate_id", "zone", "node_id", "profile", "severity", "step", "leak_lps")


def candidate_state(task):
    solver, node, area = task
    states = solver.extended(node=node, area=area)
    max_balance(solver.network, states)
    return states


def validate_signatures(solver, profiles, baseline, normal, bundle, workers):
    network = solver.network
    ids = tuple(network.sensors)
    if ids != tuple(read_json(bundle / "manifest.json")["sensors"]):
        raise ValueError("The manifest sensor order differs from the model")
    with (bundle / "pressure_signatures.csv").open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        if tuple(reader.fieldnames or ()) != (*IDENTITY_FIELDS, *ids):
            raise ValueError("Published pressure signature columns or sensor order differ")
        published = list(reader)
    inventory = [(zone, node, name, profile) for zone in network.zones for node in network.unmonitored_in(zone)
                 for name, profile in profiles.items()]
    if len(published) != len(inventory) * len(STEPS):
        raise ValueError("Incomplete published candidate/step matrix")
    base = np.array([list(sensors(network, state).values()) for state in baseline])
    normal_values = np.array([list(sensors(network, state).values()) for state in normal])
    direction = np.array([1 if spec["kind"] == "flow" else -1 for spec in network.sensors.values()])
    noise = np.array([FLOW_NOISE_SD_LPS if sign == 1 else PRESSURE_NOISE_SD_M for sign in direction])
    rows, features, metrics = [], {}, []
    jobs = [(solver, node, profile.area_m2) for _, node, _, profile in inventory]
    with ProcessPoolExecutor(max_workers=workers) as pool:
        solved = pool.map(candidate_state, jobs)
        for offset, ((zone, node, name, profile), states) in enumerate(zip(inventory, solved, strict=True)):
            candidate = f"{node}-{name}"
            actual = (np.array([list(sensors(network, state).values()) for state in states]) - base) * direction
            scored = actual[list(SCORING_STEPS)] / noise
            features[candidate] = scored
            load_envelope = np.abs((base - normal_values)[list(SCORING_STEPS)])
            local = [ids.index(sensor) for sensor in network.sensors_in(zone)]
            metrics.append({"candidate_id": candidate, "zone": zone, "node_id": node, "profile": name,
                            "max_city_sigma": float(np.abs(scored).max()),
                            "max_zone_sigma": float(np.abs(scored[:, local]).max()),
                            "above_three_sigma_plus_normal_refill_envelope": bool(np.any(
                                np.abs(actual[list(SCORING_STEPS)]) >= 3 * noise + load_envelope))})
            for step, state in enumerate(states):
                written = published[offset * len(STEPS) + step]
                expected = (candidate, zone, node, name, profile.severity, str(step))
                identity_ok = tuple(written[field] for field in IDENTITY_FIELDS[:-1]) == expected
                delta = np.abs(actual[step] - np.array([float(written[sensor]) for sensor in ids]))
                leak = state.leak[node]
                leak_delta = abs(leak - float(written["leak_lps"]))
                pressure_error = float(delta[direction == -1].max())
                flow_error = float(delta[direction == 1].max())
                accepted = (identity_ok and all(value <= EXPORT_TOL for value in (pressure_error, flow_error, leak_delta))
                            and leak > 0)
                rows.append({"candidate_id": candidate, "zone": zone, "node_id": node, "profile": name,
                             "severity": profile.severity, "step": step, "elapsed_seconds": step * STEP_SECONDS,
                             "status": "pass" if accepted else "fail", "identity_and_step_match": identity_ok,
                             "sensors_checked": len(ids), "max_pressure_delta_m": pressure_error,
                             "max_flow_delta_lps": flow_error, "recalculated_leak_lps": leak,
                             "published_leak_lps": written["leak_lps"], "leak_delta_lps": leak_delta,
                             "peak_sensor_delta_sigma": float(np.max(np.abs(actual[step] / noise)))})
    pairs = []
    for left, right in combinations(features, 2):
        distance = np.abs(features[left] - features[right])
        point = np.unravel_index(distance.argmax(), distance.shape)
        pairs.append({"candidate_a": left, "candidate_b": right, "peak_single_channel_difference_sigma": float(distance[point]),
                      "euclidean_difference_sigma": float(np.linalg.norm(distance)), "peak_sensor": ids[point[1]],
                      "peak_step": SCORING_STEPS[point[0]], "below_3sigma_single_channel": bool(distance[point] < 3)})
    return rows, metrics, pairs
