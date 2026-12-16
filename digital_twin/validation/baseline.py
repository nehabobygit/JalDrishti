"""Audit network parameters, demand and independently solved healthy output."""

import csv
import json
import math

from ..hydraulics import (EPANET_FLOW_TOLERANCE_LPS, EPANET_PRESSURE_TOLERANCE_M,
                          MASS_BALANCE_TOLERANCE_LPS, SERVICE_PRESSURE_M)
from ..scenarios import HEALTHY, STEPS, STEP_SECONDS
from .checks import head_bar, rate_lps
from .hydraulics import max_balance, pdd_fraction, sensors, zone_residuals


EXPORT_TOL = 0.00001


def read_csv(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def geometry(solver, bundle, references):
    net, model = solver.network, solver.model()
    pipes = {row["pipe_id"]: row for row in read_csv(bundle / "pipes.csv")}
    nodes = {row["node_id"]: row for row in read_csv(bundle / "nodes.csv")}
    allocations = {row["node_id"]: row for row in read_csv(bundle / "demand_allocation.csv")}
    checks = []

    def check(name, good, evidence, warning=False):
        checks.append({"check": name, "status": ("warning" if warning else "pass") if good else "fail",
                       "evidence": evidence})

    check("network identities", set(nodes) == set(model.node_name_list) == set(net.graph.nodes)
          and set(pipes) == set(model.pipe_name_list), f"{len(nodes)} nodes, {len(pipes)} links")
    check("junction elevations", all(abs(model.get_node(n).elevation - float(nodes[n]["elevation_m"])) < EXPORT_TOL
                                      and abs(model.get_node(n).elevation - net.graph.nodes[n]["elevation_m"]) < EXPORT_TOL
                                      for n in net.junctions), "INP equals terrain cache and spatial export")
    heads = {}
    for zone in net.zones:
        reservoir = f"BLR-{zone}-R"
        heads[zone] = model.get_node(reservoir).base_head
        expected = max(model.get_node(n).elevation for n in net.junctions_in(zone)) + 32
        check(f"{zone} reservoir head", abs(heads[zone] - expected) < EXPORT_TOL and
              abs(heads[zone] - float(nodes[reservoir]["source_head_m"])) < EXPORT_TOL,
              f"{heads[zone]:.6f} m above the model datum (highest zone elevation + 32 m)", warning=True)
    for kind, diameter in (("feed", .160), ("local", .125), ("local_loop", .100), ("interzone", .035)):
        edges = [(start, end, spec) for start, end, spec in net.graph.edges(data=True) if spec["kind"] == kind]
        checks_for_kind = []
        for start, end, spec in edges:
            link = model.get_link(spec["pipe_id"])
            spatial = pipes[spec["pipe_id"]]
            checks_for_kind.append(
                (link.start_node_name, link.end_node_name) == (start, end) == (spatial["from_node"], spatial["to_node"])
                and link.length > 0 and abs(link.length - float(spatial["length_m"])) < EXPORT_TOL
                and abs(link.length - spec["length_m"]) < EXPORT_TOL
                and math.isclose(link.diameter, diameter) and math.isclose(link.diameter, float(spatial["diameter_m"]))
                and link.roughness == float(spatial["roughness_hw"]) == 130
                and link.check_valve == (kind == "feed"))
        check(f"{kind} pipe dimensions and roughness", all(checks_for_kind) and bool(edges),
              f"{len(edges)} × {diameter * 1000:g} mm, lengths {min(s['length_m'] for _, _, s in edges):.1f}–"
              f"{max(s['length_m'] for _, _, s in edges):.1f} m, Hazen–Williams C=130")
    hyd = model.options.hydraulic
    check("PDD settings", hyd.demand_model in {"PDA", "PDD"} and hyd.headloss == "H-W"
          and (hyd.minimum_pressure, hyd.required_pressure, hyd.pressure_exponent) == (0, 16, .5),
          "PDD 0 m minimum, 16 m full demand, exponent 0.5")

    domestics = float(references.require("system", "Average per capita consumption", "per_capita_consumption",
                                        "L/person/day").value)
    source = [float(references.require("consumption", name, "consumption", "ML").value)
              for name in ("Domestic", "Non Domestic", "Partial Non Domestic", "Industries, BIAL, and others")]
    domestic = rate_lps(net.config["assumed_residents_per_zone"] * domestics, "L/day")
    by_zone = {"domestic": domestic, "non_domestic": domestic * (source[1] + source[2]) / source[0],
               "industrial": domestic * source[3] / source[0]}
    weights = {"domestic": (1, 1, 1, 1, 1), "non_domestic": (3, 2, 0, 1, 0),
               "industrial": (0, 0, 2, 0, 1)}
    errors = []
    for zone in net.zones:
        for index in range(5):
            name = f"BLR-{zone}-J{index}"
            demands = model.get_node(name).demand_timeseries_list
            categories = {entry.category: entry.base_value * 1000 for entry in demands if entry.base_value}
            for category, total in by_zone.items():
                expected = total * weights[category][index] / sum(weights[category])
                errors.extend((abs(expected - categories.get(category, 0.0)),
                               abs(expected - float(allocations[name][f"{category}_lps"]))))
            errors.extend(abs(sum(entry.at(step * STEP_SECONDS) * 1000 for entry in demands)
                              - float(allocations[name]["total_lps"]) * HEALTHY.demand_multiplier(zone, step))
                          for step in STEPS)
    check("per-junction demand and timestep patterns", max(errors) < EXPORT_TOL,
          f"45 junctions, 3 categories, 13 pattern steps, maximum error {max(errors):.6g} L/s")
    return checks, heads, by_zone


def validate_healthy(solver, published):
    net = solver.network
    wntr = solver.extended()
    epanet = solver.extended(engine="epanet")
    balance = {"wntr": max_balance(net, wntr), "epanet": max_balance(net, epanet)}
    if [row["step"] for row in published] != list(STEPS):
        raise ValueError("Published baseline steps are incomplete or out of order")
    rows = []
    for step, (first, second) in enumerate(zip(wntr, epanet, strict=True)):
        expected = published[step]["sensors"]
        measured = sensors(net, first)
        if set(expected) != set(net.sensors):
            raise ValueError("Published baseline sensor IDs differ")
        table_wntr, _ = zone_residuals(net, first)
        table_epanet, _ = zone_residuals(net, second)
        for zone in net.zones:
            nodes = net.junctions_in(zone)
            touching = [spec["pipe_id"] for start, end, spec in net.graph.edges(data=True)
                        if start in nodes or end in nodes]
            pressure_error = max(abs(first.pressure[node] - second.pressure[node]) for node in nodes)
            flow_error = max(abs(first.flow[pipe] - second.flow[pipe]) for pipe in touching)
            export_error = max(abs(measured[sensor] - expected[sensor]) for sensor in net.sensors_in(zone))
            minimum = min(state.pressure[node] for state in (first, second) for node in nodes)
            maximum = max(state.pressure[node] for state in (first, second) for node in nodes)
            feed = f"BLR-{zone}-FEED"
            reverse = min(first.flow[feed], second.flow[feed]) < -MASS_BALANCE_TOLERANCE_LPS
            ok = (pressure_error <= EPANET_PRESSURE_TOLERANCE_M and flow_error <= EPANET_FLOW_TOLERANCE_LPS
                  and export_error <= EXPORT_TOL and SERVICE_PRESSURE_M <= minimum <= maximum <= 85 and not reverse
                  and max(table_wntr[zone], table_epanet[zone]) <= MASS_BALANCE_TOLERANCE_LPS)
            rows.append({"step": step, "elapsed_seconds": step * STEP_SECONDS, "zone": zone,
                         "status": "pass" if ok else "fail", "minimum_pressure_m": minimum,
                         "maximum_pressure_m": maximum, "max_engine_pressure_difference_m": pressure_error,
                         "max_engine_link_flow_difference_lps": flow_error, "max_published_sensor_difference": export_error,
                         "wntr_feed_lps": first.flow[feed], "epanet_feed_lps": second.flow[feed],
                         "wntr_zone_balance_lps": table_wntr[zone], "epanet_zone_balance_lps": table_epanet[zone],
                         "max_velocity_m_s": max(first.velocity[pipe] for pipe in touching),
                         "reverse_check_valve_feed": reverse})
    inlet_deltas = [abs(sum(a.flow[pipe] - b.flow[pipe] for pipe in net.inlet_pipe_ids)) for a, b in zip(wntr, epanet)]
    high, node, step = max((value, node, step) for step, state in enumerate(wntr) for node, value in state.pressure.items())
    velocity = sorted(value for state in wntr for value in state.velocity.values())
    return wntr, rows, {"balance": balance, "maximum_total_inlet_delta_lps": max(inlet_deltas),
                        "inlet_comparison": "pass" if max(inlet_deltas) <= EPANET_FLOW_TOLERANCE_LPS else "fail",
                        "peak": {"m": high, "bar": head_bar(high), "junction": node, "step": step,
                                 "terrain_elevation_m": net.graph.nodes[node]["elevation_m"],
                                 "hydraulic_grade_m": high + net.graph.nodes[node]["elevation_m"]},
                        "velocity_m_s": {"min": velocity[0], "max": velocity[-1],
                                         "below_0_3_m_s_link_steps": sum(value < .3 for value in velocity),
                                         "link_steps": len(velocity)}}


def transfer_sensitivity(solver, baseline):
    network = solver.network
    transfer = [spec["pipe_id"] for _, _, spec in network.graph.edges(data=True) if spec["kind"] == "interzone"]
    rows = []
    for diameter in (25, 35, 50, 65):
        try:
            trial = baseline if diameter == 35 else solver.extended(transfer_diameter=diameter / 1000)
            balances = max_balance(network, trial)
            heads = [(pressure, node, step) for step, state in enumerate(trial) for node, pressure in state.pressure.items()]
            maximum, maximum_node, maximum_step = max(heads)
            minimum = min(heads)[0]
            rows.append({"diameter_mm": diameter, "transfer_pipes": len(transfer),
                         "status": "pass" if SERVICE_PRESSURE_M <= minimum <= maximum <= 85 else "warning",
                         "min_head_m": minimum, "max_head_m": maximum,
                         "max_head_node": maximum_node, "max_head_step": maximum_step,
                         "max_delta_from_published_m": max(abs(a.pressure[node] - b.pressure[node])
                                                           for a, b in zip(baseline, trial) for node in a.pressure),
                         "max_transfer_lps": max(abs(state.flow[pipe]) for state in trial for pipe in transfer),
                         "max_transfer_velocity_m_s": max(state.velocity[pipe] for state in trial for pipe in transfer),
                         "max_balance_error_lps": max(balances.values()),
                         "evidence": "WNTR converged at all 13 steps" if maximum <= 85 and minimum >= SERVICE_PRESSURE_M
                         else "WNTR converged at all 13 steps; outside the existing healthy envelope"})
        except (RuntimeError, ValueError) as error:
            rows.append({"diameter_mm": diameter, "transfer_pipes": len(transfer), "status": "warning",
                         "min_head_m": "", "max_head_m": "", "max_head_node": "", "max_head_step": "",
                         "max_delta_from_published_m": "",
                         "max_transfer_lps": "", "max_transfer_velocity_m_s": "", "max_balance_error_lps": "",
                         "evidence": str(error)})
    return rows


def demand_error(solver, states, case):
    network = solver.network
    model = solver.model()
    error = 0
    for step, state in enumerate(states):
        for node in network.junctions:
            zone = network.graph.nodes[node]["zone"]
            h = model.options.hydraulic
            fraction = pdd_fraction(state.pressure[node], h.minimum_pressure, h.required_pressure, h.pressure_exponent)
            expected = network.graph.nodes[node]["base_demand_lps"] * case.demand_multiplier(zone, step) * fraction
            error = max(error, abs(expected - state.delivered[node]))
    return error
