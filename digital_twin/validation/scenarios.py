"""Recalculate examples, layer sensor missingness, and verify impact accounting."""

import math
from collections import defaultdict
from dataclasses import replace

from ..calibration import DISCHARGE_COEFFICIENT, GRAVITY_M_S2
from ..citywide.events import examples
from ..hydraulics import SERVICE_PRESSURE_M
from ..impact import calculate_impact
from ..scenarios import HEALTHY, SCORING_STEPS, STEPS, STEP_SECONDS
from .baseline import EXPORT_TOL, demand_error, read_csv, read_json
from .checks import impact, valued_loss
from .hydraulics import max_balance, sensors


FLOW_EPS = .00001


def check_missing_behavior():
    stable = {4: {"A": 13, "B": 16}, 5: {"A": 13, "B": 16}, 6: {"A": 13, "B": 16}}
    changed = {4: {"A": 11, "B": 15}, 5: {"A": 10, "B": None}, 6: {"A": 10, "B": 15}}
    expected, observed = {4: 2, 5: 2, 6: 2}, {4: 3, 5: None, 6: float("nan")}
    result = impact(stable, changed, expected, observed, (4, 5, 6), ("A", "B"), SERVICE_PRESSURE_M)
    actual = calculate_impact(observed, expected, stable, changed, (4, 5, 6))
    absent = calculate_impact({}, expected, stable, {}, (4, 5, 6))
    return {"status": "pass" if result == (300, ("A",), (5, 6), (5,)) and
            result == (actual.unexplained_litres, actual.affected_nodes, actual.flow_gap_steps, actual.pressure_gap_steps)
            and absent.unexplained_litres is None and absent.valid_service_intervals == 0 else "fail",
            "partial_flow_gap_steps": result[2], "partial_pressure_gap_steps": result[3],
            "all_missing_volume": absent.unexplained_litres}


def published_checks(solver, profiles, baseline, cost, bundle):
    network = solver.network
    stored = defaultdict(list)
    for row in read_json(bundle / "example_runs.json"):
        stored[row["run"]].append(row)
    source_rows = read_csv(bundle / "zone_impact.csv")
    published = {(row["run"], row["zone"]): row for row in source_rows}
    if len(source_rows) != len(published):
        raise ValueError("Duplicate published impact keys")
    scenario_specs = examples(network, profiles)
    if set(stored) != {run for run, _, _ in scenario_specs}:
        raise ValueError("Published example runs differ from the configured scenarios")
    normal = solver.solve(scenario_specs[0][2])
    scenario_rows, impact_rows = [], []
    max_orifice_error = 0.0
    min_network_pressure = math.inf
    outage_reading_gaps = 0
    for run, target, case in scenario_specs:
        changed = solver.solve(case)
        min_network_pressure = min(min_network_pressure, *(min(state.pressure.values()) for state in changed))
        balances = max_balance(network, changed)
        max_demand_error = demand_error(solver, changed, case)
        replay = stored[run]
        if [row["step"] for row in replay] != list(STEPS):
            raise ValueError(f"Bad timesteps for {run}")
        for zone in network.zones:
            nodes = network.junctions_in(zone)
            zone_ids = network.sensors_in(zone)
            scope = target or zone
            base_heads = {step: {node: state.pressure[node] for node in nodes} for step, state in enumerate(baseline)}
            heads = {step: {node: state.pressure[node] for node in nodes} for step, state in enumerate(changed)}
            feed = network.sensors[zone_ids[0]]["pipe_id"]
            expected_feed = {step: state.flow[feed] for step, state in enumerate(baseline)}
            observed_feed = {step: state.flow[feed] for step, state in enumerate(changed)}
            volume, affected, flow_gaps, pressure_gaps = impact(
                base_heads, heads, expected_feed, observed_feed, SCORING_STEPS, nodes, SERVICE_PRESSURE_M)
            rates = [sum(changed[step].leak.get(node, 0) for node in nodes) for step in SCORING_STEPS]
            loss = valued_loss(rates, cost)
            prior = published.pop((run, zone))
            differences = {key: abs(value - float(prior[key]))
                           for key, value in {"unexplained_reservoir_feed_litres": volume, **loss}.items()}
            matched = (max(differences.values()) < .001 and int(prior["affected_node_count"]) == len(affected)
                       and prior["affected_nodes"] == "|".join(affected) and not flow_gaps and not pressure_gaps)
            observed_gaps = sum(reading["sensors"][sensor] is None for reading in replay for sensor in zone_ids)
            outage_reading_gaps += observed_gaps
            impact_rows.append({"run": run, "zone": zone, "status": "pass" if matched else "fail",
                                "affected_node_count": len(affected), "affected_nodes": "|".join(affected),
                                "unexplained_reservoir_feed_litres": volume, **loss,
                                "max_published_numeric_error": max(differences.values()),
                                "published_affected_node_count": int(prior["affected_node_count"]),
                                "solver_flow_gap_steps": "|".join(map(str, flow_gaps)),
                                "solver_pressure_gap_steps": "|".join(map(str, pressure_gaps)),
                                "replay_missing_channel_steps": observed_gaps})
            expected_nulls, reported_nulls = set(), set()
            error = 0.0
            for step, state in enumerate(changed):
                sensor_map = sensors(network, state)
                if set(replay[step]["sensors"]) != set(network.sensors):
                    raise ValueError(f"Bad sensor IDs for {run}")
                for sensor in zone_ids:
                    recorded = replay[step]["sensors"][sensor]
                    if case.missing_sensor(step) == sensor:
                        expected_nulls.add((step, sensor))
                    if recorded is None:
                        reported_nulls.add((step, sensor))
                    else:
                        value = sensor_map[sensor] if network.sensors[sensor]["kind"] == "pressure" else max(0., sensor_map[sensor])
                        error = max(error, abs(value - recorded))
            if zone != scope:
                if reported_nulls != expected_nulls or error > EXPORT_TOL:
                    raise ValueError(f"Out-of-zone replay mismatch for {run} in {zone}")
                continue
            head_min = min(state.pressure[node] for state in changed for node in nodes)
            rate = [sum(state.leak.get(node, 0) for node in nodes) for state in changed]
            first_event = next((step for step, q in enumerate(rate) if q > 0), None)
            total = [sum(state.delivered[node] for node in nodes) for state in changed]
            base_total = [sum(state.delivered[node] for node in nodes) for state in baseline]
            head_delta = max(base_heads[step][node] - heads[step][node] for step in STEPS for node in nodes)
            behavior = False
            kind = case.kind
            if kind == "normal":
                behavior = max(total) - min(total) < FLOW_EPS and not any(rate)
            elif kind == "healthy_refill":
                behavior = total[0] > total[-1] and all(a + FLOW_EPS >= b for a, b in zip(total, total[1:])) and not any(rate)
                behavior &= any(changed[-1].pressure[node] > changed[0].pressure[node] for node in nodes)
            elif kind == "consumption_spike":
                behavior = total[case.spike_start] > base_total[case.spike_start] and not any(rate) and head_delta > 0
                behavior &= all(abs(total[step] - base_total[step]) < FLOW_EPS for step in STEPS
                                if not case.spike_start <= step < case.spike_start + case.spike_steps)
            elif kind in {"gradual", "sudden"}:
                error_orifice = max(abs(rate[step] - 1000 * DISCHARGE_COEFFICIENT * case.leak_area(step) *
                                        math.sqrt(2 * GRAVITY_M_S2 * max(0, heads[step][case.leak_node])))
                                    for step in STEPS)
                max_orifice_error = max(max_orifice_error, error_orifice)
                ramp = rate[case.leak_start:case.leak_start + case.leak_ramp_steps]
                behavior = first_event == case.leak_start and error_orifice < .0001 and head_delta > 0
                behavior &= all(a < b for a, b in zip(ramp, ramp[1:]))
            elif kind == "pressure_outage":
                behavior = bool(expected_nulls) and not any(rate) and abs(head_delta) < EXPORT_TOL
                behavior &= all(abs(a - b) < FLOW_EPS for a, b in zip(total, base_total))
            passed = (behavior and reported_nulls == expected_nulls and error <= EXPORT_TOL and
                      max_demand_error <= EXPORT_TOL and head_min >= SERVICE_PRESSURE_M)
            scenario_rows.append({"run": run, "zone": zone, "scenario": kind, "status": "pass" if passed else "fail",
                                  "expected_behavior": behavior, "minimum_head_m": head_min, "peak_head_deficit_m": head_delta,
                                  "initial_delivered_lps": total[0], "final_delivered_lps": total[-1],
                                  "peak_excess_delivery_lps": max(a - b for a, b in zip(total, base_total)),
                                  "leak_onset_step": first_event, "peak_physical_leak_lps": max(rate),
                                  "max_pdd_delivery_error_lps": max_demand_error, "max_balance_error_lps": max(balances.values()),
                                  "expected_missing_sensor_samples": len(expected_nulls), "actual_missing_sensor_samples": observed_gaps,
                                  "max_published_sensor_delta": error})
    if published:
        raise ValueError("Published impacts include unexpected run/zone rows")
    return scenario_rows, impact_rows, {"maximum_orifice_delta_lps": max_orifice_error,
                                        "outage_reading_gaps": outage_reading_gaps,
                                        "minimum_pressure_all_example_nodes_m": min_network_pressure}


def synthetic_stress(solver, baseline, cost):
    # Search effective openings at the lowest-pressure uninstrumented junction.
    net = solver.network
    candidates = [node for zone in net.zones for node in net.unmonitored_in(zone)]
    node = min(candidates, key=lambda item: min(state.pressure[item] for state in baseline))
    attempts = []
    for mm in (20, 35, 50, 70, 100, 125):
        area = math.pi * (mm / 2000) ** 2
        case = replace(HEALTHY, kind="synthetic_pressure_threshold_stress", leak_node=node,
                       leak_start=4, leak_area_m2=area, leak_basis="synthetic_stress")
        try:
            states = solver.solve(case)
            balance = max_balance(net, states)
        except (RuntimeError, ValueError) as error:
            attempts.append({"effective_opening_diameter_mm": mm, "status": "warning", "reason": str(error)})
            continue
        by_step = {step: sorted(n for n in net.junctions
                                if baseline[step].pressure[n] >= SERVICE_PRESSURE_M > states[step].pressure[n])
                   for step in SCORING_STEPS}
        affected = sorted({item for values in by_step.values() for item in values})
        attempts.append({"effective_opening_diameter_mm": mm, "status": "pass",
                         "minimum_pressure_m": min(min(s.pressure.values()) for s in states), "affected_nodes": affected})
        if affected:
            delivery_error = demand_error(solver, states, case)
            record = {"status": "pass" if delivery_error <= EXPORT_TOL else "fail",
                    "scenario": case.kind, "simulated": True, "junction": node,
                    "effective_opening_diameter_mm": mm, "area_m2": area, "affected_nodes": affected,
                    "threshold_m": SERVICE_PRESSURE_M, "crossings": [
                        {"step": step, "elapsed_seconds": step * STEP_SECONDS, "node": item,
                         "healthy_m": baseline[step].pressure[item], "stress_m": states[step].pressure[item]}
                        for step, values in by_step.items() for item in values],
                    "pdd_delivery_error_lps": delivery_error, "mass_balance": balance,
                    "peak_discharge_lps": max(state.leak.get(node, 0) for state in states),
                    "loss": valued_loss([states[step].leak[node] for step in SCORING_STEPS], cost),
                    "attempts": attempts}
            replay = [{"run": case.kind, "step": step, "sensors": {sensor: round(value, 6)
                       for sensor, value in sensors(net, state).items()}} for step, state in enumerate(states)]
            return record, replay
    return {"status": "fail", "scenario": "synthetic_pressure_threshold_stress", "attempts": attempts}, []
