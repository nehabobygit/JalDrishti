"""Compare reference equations with raw WNTR and EPANET result columns in SI units."""

import math
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import wntr

from ..hydraulics import SOLVER_OPTIONS
from ...hydraulics import MASS_BALANCE_TOLERANCE_LPS


G = 9.80665
HW_COEFFICIENT = 10.67


def head_loss(flow, length, diameter, roughness, minor_loss=0):
    """Signed full-pipe loss in m, with optional dimensionless fitting loss K."""
    friction = HW_COEFFICIENT * length * abs(flow) ** 1.852 / (roughness ** 1.852 * diameter ** 4.871)
    return math.copysign(friction + minor_loss * velocity(flow, diameter) ** 2 / (2 * G), flow)


def velocity(flow, diameter):
    return abs(flow) / (math.pi * diameter ** 2 / 4)


def orifice(area, discharge_coefficient, pressure):
    return discharge_coefficient * area * math.sqrt(2 * G * max(0, pressure))


def delivered(requested, pressure, minimum, required, exponent):
    if pressure <= minimum:
        return 0.0
    if pressure >= required:
        return requested
    return requested * ((pressure - minimum) / (required - minimum)) ** exponent


def comparison(test, case, engine, time_s, asset, unit, expected, actual, abs_tol, rel_tol=0, evidence=""):
    """Compare finite results using a documented numerical tolerance in the row's unit."""
    expected, actual = float(expected), float(actual)
    error = abs(actual - expected)
    limit = max(abs_tol, rel_tol * abs(expected))
    return {"test": test, "case": case, "engine": engine, "time_s": time_s, "asset": asset, "unit": unit,
            "expected": expected, "actual": actual, "absolute_error": error,
            "relative_error_pct": 100 * error / abs(expected) if expected else None,
            "absolute_tolerance": abs_tol, "relative_tolerance_pct": 100 * rel_tol,
            "acceptance": f"abs(actual-expected) <= {limit:.9g} {unit}",
            "status": "PASS" if math.isfinite(error) and error <= limit else "FAIL", "evidence": evidence}


def solve(model, engine):
    if engine == "WNTR":
        result = wntr.sim.WNTRSimulator(model).run_sim(convergence_error=True, solver_options=SOLVER_OPTIONS)
    else:
        # The toolkit creates files in the current directory even with an explicit prefix.
        with TemporaryDirectory(prefix="scientific-epanet-") as scratch:
            previous = Path.cwd()
            try:
                os.chdir(scratch)
                result = wntr.sim.EpanetSimulator(model).run_sim(version=2.2, convergence_error=True)
            finally:
                os.chdir(previous)
            report = (Path(scratch) / "temp.rpt").read_text(errors="replace")
            if "WARNING:" in report.upper() or "SYSTEM UNBALANCED" in report.upper():
                raise ValueError("EPANET reported a hydraulic warning")
    if getattr(result, "error_code", None) not in (None, 0):
        raise ValueError(f"{engine} reported result error {result.error_code}")
    return result


def expected_demand(node, time_s, options):
    return options.demand_multiplier * math.fsum(entry.at(time_s) for entry in node.demand_timeseries_list)


def topology(model):
    junctions = set(model.junction_name_list)
    incident = {node: [] for node in model.junction_name_list}
    boundary = []
    for name, link in model.links():
        first, second = link.start_node_name, link.end_node_name
        if first in junctions:
            incident[first].append((name, -1))
        if second in junctions:
            incident[second].append((name, 1))
        if (first in junctions) != (second in junctions):
            boundary.append((name, 1 if first not in junctions else -1))
    return incident, boundary


def mass_rows(model, result, case, engine):
    """Balance using the INP endpoints, raw signed flows and nodal withdrawals."""
    if model.tank_name_list:
        raise ValueError("City balance requires fixed supply boundaries and no storage")
    incident, boundary = topology(model)
    demands = result.node["demand"]
    leaks = result.node.get("leak_demand")
    tolerance = MASS_BALANCE_TOLERANCE_LPS
    for time_s, flows in result.link["flowrate"].iterrows():
        withdrawals = {}
        for node, edges in incident.items():
            signed = [direction * flows[name] for name, direction in edges]
            incoming = math.fsum(flow for flow in signed if flow > 0)
            outgoing = -math.fsum(flow for flow in signed if flow < 0)
            # EPANET puts emitter withdrawal into nodal demand. WNTR reports it separately.
            withdrawals[node] = demands.at[time_s, node] + (leaks.at[time_s, node] if leaks is not None else 0)
            yield comparison("junction continuity", case, engine, time_s, node, "L/s",
                             (outgoing + withdrawals[node]) * 1000, incoming * 1000, tolerance,
                             evidence="Signed pipe inflow versus pipe outflow plus solver withdrawal")
        net_supply = math.fsum(sign * flows[name] for name, sign in boundary)
        yield comparison("network continuity", case, engine, time_s, "all junctions", "L/s",
                         math.fsum(withdrawals.values()) * 1000, net_supply * 1000, tolerance,
                         evidence="Reservoir cut-set flow versus sum of junction withdrawals")
        source_outflow = -math.fsum(demands.at[time_s, node] for node in model.reservoir_name_list)
        yield comparison("external supply", case, engine, time_s, "all reservoirs", "L/s",
                         source_outflow * 1000, net_supply * 1000, tolerance,
                         evidence="Independent reservoir result columns versus the pipe cut set")


def city_equation_rows(model, result, pipe_examples, case, engine, emitter_node=None, area=0, cd=0.75):
    options = model.options.hydraulic
    pressures, heads, demands = (result.node[key] for key in ("pressure", "head", "demand"))
    leak_results = result.node.get("leak_demand")
    for time_s, flows in result.link["flowrate"].iterrows():
        for node in model.junction_name_list:
            z = model.get_node(node).elevation
            p = pressures.at[time_s, node]
            yield comparison("pressure plus elevation", case, engine, time_s, node, "m", z + p,
                             heads.at[time_s, node], 1e-4, evidence=f"Elevation={z:.6g} m; gauge head={p:.9g} m")
            requested = expected_demand(model.get_node(node), time_s, options)
            service = delivered(requested, p, options.minimum_pressure, options.required_pressure, options.pressure_exponent)
            if node != emitter_node or engine == "WNTR":
                yield comparison("pressure-dependent demand", case, engine, time_s, node, "L/s",
                                 service * 1000, demands.at[time_s, node] * 1000, 0.0004,
                                 evidence=f"Gauge head={p:.9g} m; requested={requested * 1000:.9g} L/s")
            if node == emitter_node:
                if engine == "WNTR":
                    leak = leak_results.at[time_s, node]
                    basis = "Raw WNTR leak_demand"
                else:
                    if p < options.required_pressure:
                        raise ValueError("Emitter subtraction requires full pressure-dependent demand")
                    leak = demands.at[time_s, node] - requested
                    basis = "EPANET total junction withdrawal minus known full service demand"
                yield comparison("orifice discharge", case, engine, time_s, node, "L/s",
                                 orifice(area, cd, p) * 1000, leak * 1000, 5e-5, .001,
                                 evidence=f"{basis}; Cd={cd:g}; A={area:.10g} m^2; gauge head={p:.9g} m")
        for name, pipe in model.pipes():
            q = flows[name]
            yield comparison("flow and velocity", case, engine, time_s, name, "m/s", velocity(q, pipe.diameter),
                             abs(result.link["velocity"].at[time_s, name]), 2e-5,
                             evidence=f"Signed flow={q*1000:.9g} L/s; diameter={pipe.diameter:.9g} m")
            if name not in pipe_examples:
                continue
            loss = heads.at[time_s, pipe.start_node_name] - heads.at[time_s, pipe.end_node_name]
            yield comparison("Hazen-Williams head loss", case, engine, time_s, name, "m",
                             head_loss(q, pipe.length, pipe.diameter, pipe.roughness, pipe.minor_loss), loss,
                             .0002, .005, evidence=f"q={q * 1000:.9g} L/s; L={pipe.length:.9g} m; "
                             f"D={pipe.diameter:.9g} m; C={pipe.roughness:g}; K={pipe.minor_loss:g}; "
                             f"H_start={heads.at[time_s, pipe.start_node_name]:.9g} m; "
                             f"H_end={heads.at[time_s, pipe.end_node_name]:.9g} m")


def tighten_epanet_convergence(model):
    """Sensitivity probe only. Keep this separate from the published solver settings."""
    model.options.hydraulic.accuracy = 1e-5
    # WNTR's INP writer emits FLOWCHANGE in the model's declared native flow units.
    model.options.hydraulic.flowchange = 1e-5


def reduced_head_fixture(engine, pressure, *, diagnostic=False):
    """Use a one-pipe network with an analytical source head for the target pressure."""
    model = wntr.network.WaterNetworkModel()
    hyd = model.options.hydraulic
    hyd.demand_model = "PDD"
    hyd.minimum_pressure, hyd.required_pressure, hyd.pressure_exponent = 0, 16, .5
    z, requested = 40, .001
    expectation = delivered(requested, pressure, 0, 16, .5)
    source = z + pressure + head_loss(expectation, 50, .125, 130)
    model.add_reservoir("source", base_head=source)
    model.add_junction("load", elevation=z, base_demand=requested)
    model.add_pipe("test-pipe", "source", "load", length=50, diameter=.125, roughness=130)
    if diagnostic:
        hyd.inpfile_units = "LPS"
        tighten_epanet_convergence(model)
    result = solve(model, engine)
    case = f"analytical target {pressure:g} m" + ("; tighter solver diagnostic" if diagnostic else "")
    observed_pressure = result.node["pressure"].at[0, "load"]
    actual_delivery = result.node["demand"].at[0, "load"] * 1000
    return [
        comparison("PDD fixture gauge head", case, engine, 0, "load", "m", pressure, observed_pressure, .002,
                   evidence="Source head set independently from target pressure and manual pipe loss"),
        comparison("PDD fixture delivered demand", case, engine, 0, "load", "L/s", expectation * 1000,
                   actual_delivery, .004, evidence="1 L/s requested; zero below 0 m, partial to 16 m, full above 16 m"),
        comparison("PDD fixture continuity", case, engine, 0, "load", "L/s", actual_delivery,
                   result.link["flowrate"].at[0, "test-pipe"] * 1000, MASS_BALANCE_TOLERANCE_LPS,
                   evidence="Raw pipe inflow versus raw delivered demand"),
    ]
