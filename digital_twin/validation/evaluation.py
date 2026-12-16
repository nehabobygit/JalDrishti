"""Make a fresh, sensor-only blind bundle with separate evaluator ground truth."""

import csv
import json
import random
import secrets
from concurrent.futures import ProcessPoolExecutor
from dataclasses import asdict, replace
from pathlib import Path
from tempfile import TemporaryDirectory

from ..citywide.replay import validate_observations
from ..datasets import FLOW_NOISE_SD_LPS, PRESSURE_NOISE_SD_M
from ..hydraulics import SERVICE_PRESSURE_M
from ..scenarios import LAST_STEP, STEPS, STEP_SECONDS, Scenario
from .hydraulics import max_balance, sensors


REPOSITORY = Path(__file__).resolve().parents[2]


def check_locations(public, private):
    public, private = Path(public).resolve(), Path(private).resolve()
    if private.is_relative_to(REPOSITORY) or REPOSITORY.is_relative_to(private):
        raise ValueError("Evaluator root must be a dedicated directory outside the repository")
    if public.is_relative_to(private) or private.is_relative_to(public):
        raise ValueError("Public and evaluator roots must be disjoint")
    return public, private


def design(network, profiles, rng):
    """Draw unseen time windows, locations and loads with every zone represented."""
    zones = list(network.zones)
    rng.shuffle(zones)
    cases = []
    for index, zone in enumerate(zones + zones[:4]):
        kind = ("gradual" if index % 2 == 0 else "sudden") if index < len(zones) else (
            "normal", "tank_refill", "demand_spike", "sensor_failure")[index - len(zones)]
        start = rng.randint(2, 7)
        end = min(LAST_STEP, start + rng.randint(3, 5))
        case = Scenario(kind, base_scale=rng.uniform(.94, 1.09),
                        refill_scale=rng.uniform(.18, .60) if kind not in {"normal", "sensor_failure"} else 0.0,
                        refill_start=rng.choice((0, 1)), refill_steps=rng.choice((4, 5, 6)),
                        noise_seed=rng.getrandbits(128))
        if index < len(zones):
            profile = profiles[tuple(profiles)[index % len(profiles)]]
            case = replace(case, leak_node=rng.choice(network.unmonitored_in(zone)),
                           leak_start=start, leak_ramp_steps=rng.choice((2, 3)) if kind == "gradual" else 1,
                           leak_area_m2=profile.area_m2 * rng.uniform(.8, 1.22),
                           leak_basis="synthetic_variation_of_physical_reference", leak_profile=profile.name)
        if kind == "demand_spike":
            case = replace(case, spike_zone=zone, spike_start=start, spike_steps=3, spike_scale=rng.uniform(.23, .51))
        if (index % 4 == 2 and case.leak_node) or kind == "sensor_failure":
            case = replace(case, offline_sensor=rng.choice(network.sensors_in(zone)),
                           offline_start=rng.randint(2, 6), offline_steps=rng.randint(2, 4))
        cases.append((f"r{secrets.token_hex(16)}", zone, case, end if case.leak_node else None))
    rng.shuffle(cases)
    return cases


def run_case(task):
    solver, (run, zone, case, stop) = task
    network = solver.network
    states = solver.solve(case, stop)
    max_balance(network, states)
    counterfactual = solver.solve(replace(case, leak_node="", leak_area_m2=0)) if case.leak_node else states
    max_balance(network, counterfactual)
    noise = random.Random(case.noise_seed)
    readings = []
    affected_by_step = {}
    for step, (state, baseline) in enumerate(zip(states, counterfactual, strict=True)):
        channels = {}
        for name, value in sensors(network, state).items():
            flow = network.sensors[name]["kind"] == "flow"
            observed = value + noise.gauss(0, FLOW_NOISE_SD_LPS if flow else PRESSURE_NOISE_SD_M)
            channels[name] = None if name == case.missing_sensor(step) else round(max(0., observed) if flow else observed, 6)
        readings.append({"run": run, "step": step, "sensors": channels})
        if step < LAST_STEP:
            affected_by_step[str(step)] = sorted(node for node in network.junctions
                                                 if baseline.pressure[node] >= SERVICE_PRESSURE_M > state.pressure[node])
    rates = [sum(state.leak.values()) for state in states[:LAST_STEP]]
    volume = sum(rates) * STEP_SECONDS
    affected = sorted({node for values in affected_by_step.values() for node in values})
    truth = {"run": run, "actual_scenario": case.kind, "is_leak": bool(case.leak_node), "actual_zone": zone
             if case.leak_node or case.spike_zone or case.offline_sensor else "citywide", "actual_junction": case.leak_node,
             "leak_onset_step": case.leak_start if case.leak_node else None, "leak_stop_step_exclusive": stop,
             "leak_duration_seconds": (stop - case.leak_start) * STEP_SECONDS if stop is not None else 0,
             "peak_solver_leak_lps": max(rates), "mean_solver_leak_lps_when_scheduled": volume / (
                 (stop - case.leak_start) * STEP_SECONDS) if stop is not None else 0.0,
             "solver_leak_volume_l": volume, "affected_junctions": "|".join(affected),
             "failed_sensor": case.offline_sensor, "failure_start_step": case.offline_start if case.offline_sensor else None,
             "failure_duration_seconds": case.offline_steps * STEP_SECONDS}
    if case.leak_node and (not all(value > 0 for value in rates[case.leak_start:stop])
                           or any(rates[:case.leak_start]) or any(rates[stop:])):
        raise ValueError("Solved leak discharge disagrees with the scheduled event window")
    return readings, truth, {"definition": asdict(case), "leak_lps_by_interval": rates,
                             "affected_junctions_by_interval": affected_by_step}


def write_evaluation(solver, profiles, public, private, workers):
    public, private = check_locations(public, private)
    seed = secrets.randbits(256)
    cases = design(solver.network, profiles, random.Random(seed))
    name = f"phase2-{secrets.token_hex(8)}"
    public.mkdir(parents=True, exist_ok=True)
    private.mkdir(parents=True, exist_ok=True, mode=0o700)
    with ProcessPoolExecutor(max_workers=workers) as pool:
        solved = list(pool.map(run_case, ((solver, case) for case in cases)))
    rows = [row for run, _, _ in solved for row in run]
    validate_observations(rows, solver.network.sensors.keys(), len(cases))
    with TemporaryDirectory(prefix=".phase2-", dir=public) as pub_stage, \
            TemporaryDirectory(prefix=".phase2-", dir=private) as priv_stage:
        public_bundle = Path(pub_stage) / name
        private_bundle = Path(priv_stage) / name
        public_bundle.mkdir()
        private_bundle.mkdir(mode=0o700)
        (public_bundle / "blind_runs.json").write_text(json.dumps(rows, separators=(",", ":"), allow_nan=False),
                                                      encoding="utf-8")
        truth = [record for _, record, _ in solved]
        with (private_bundle / "truth.csv").open("x", encoding="utf-8", newline="") as file:
            writer = csv.DictWriter(file, fieldnames=tuple(truth[0]))
            writer.writeheader()
            writer.writerows(truth)
        answers = {truth_row["run"]: details for _, truth_row, details in solved}
        with (private_bundle / "private_scenarios.json").open("x", encoding="utf-8") as file:
            json.dump({"seed": str(seed), "answers": answers}, file, indent=2, allow_nan=False)
        for file in private_bundle.iterdir():
            file.chmod(0o600)
        if (public / name).exists() or (private / name).exists():
            raise FileExistsError(name)
        private_bundle.rename(private / name)
        public_bundle.rename(public / name)
    return name, len(cases), len(rows)
