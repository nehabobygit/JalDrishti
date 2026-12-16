"""Solve the simulated network and cross-check the exported INP with EPANET."""

import subprocess
import sys
from dataclasses import dataclass
from math import isfinite
from pathlib import Path
from tempfile import TemporaryDirectory

import wntr

from .calibration import DISCHARGE_COEFFICIENT
from .scenarios import HEALTHY, STEP_SECONDS, STEPS


SERVICE_PRESSURE_M = 12.0
MINIMUM_PRESSURE_M = 0.0
REQUIRED_PRESSURE_M = 16.0
MASS_BALANCE_TOLERANCE_LPS = 0.002
EPANET_PRESSURE_TOLERANCE_M = 0.05
EPANET_FLOW_TOLERANCE_LPS = 0.02


@dataclass(frozen=True)
class Snapshot:
    flow_lps: float
    pressure_m: dict
    pipe_flow_lps: dict
    delivered_lps: dict
    leak_lps: dict

    @property
    def balance_error_lps(self):
        return abs(self.flow_lps - sum(self.delivered_lps.values()) - sum(self.leak_lps.values()))


def make_model(network, scenario, step=None):
    model = wntr.network.WaterNetworkModel()
    model.options.hydraulic.demand_model = "PDD"
    model.options.hydraulic.headloss = "H-W"
    model.options.hydraulic.minimum_pressure = MINIMUM_PRESSURE_M
    model.options.hydraulic.required_pressure = REQUIRED_PRESSURE_M
    model.options.hydraulic.pressure_exponent = 0.5
    model.options.time.duration = (len(STEPS) - 1) * STEP_SECONDS if step is None else 0
    model.options.time.hydraulic_timestep = STEP_SECONDS
    model.options.time.report_timestep = STEP_SECONDS
    model.options.time.pattern_timestep = STEP_SECONDS
    for reservoir in network.reservoir_ids:
        source = network.graph.nodes[reservoir]
        model.add_reservoir(reservoir, base_head=source["source_head_m"], coordinates=tuple(source["at"]))

    for name in network.junctions:
        node = network.graph.nodes[name]
        category_demands = node.get("demand_by_category_lps")
        demand = 0 if category_demands is not None else node["base_demand_lps"] / 1000
        pattern = None
        multiplier = 1
        if step is None:
            pattern = f"demand_{name}"
            model.add_pattern(pattern, [scenario.demand_multiplier(node["zone"], i) for i in STEPS])
        else:
            multiplier = scenario.demand_multiplier(node["zone"], step)
        model.add_junction(name, base_demand=demand * multiplier, demand_pattern=pattern,
                           elevation=node["elevation_m"], coordinates=tuple(node["at"]))
        if category_demands is not None:
            junction = model.get_node(name)
            for category, flow in category_demands.items():
                if flow > 0:
                    junction.add_demand(flow * multiplier / 1000, pattern, category=category)

    for start, end, pipe in network.graph.edges(data=True):
        model.add_pipe(pipe["pipe_id"], start, end, length=pipe["length_m"],
                       diameter=pipe["diameter_m"], roughness=pipe["roughness_hw"],
                       check_valve=pipe.get("check_valve", False))

    if step is not None and (area := scenario.leak_area(step)) > 0:
        model.get_node(scenario.leak_node).add_leak(
            model, area=area, discharge_coeff=DISCHARGE_COEFFICIENT, start_time=0,
        )
    return model


def read_snapshot(network, results, seconds):
    junctions = list(network.junctions)
    pressure = results.node["pressure"].loc[seconds, junctions]
    delivery = results.node["demand"].loc[seconds, junctions] * 1000
    pipe_flows = results.link["flowrate"].loc[seconds] * 1000
    leak = results.node.get("leak_demand")
    leak_lps = {} if leak is None else (leak.loc[seconds, junctions] * 1000).to_dict()
    inflow = sum(float(pipe_flows[pipe]) for pipe in network.inlet_pipe_ids)
    snapshot = Snapshot(inflow, pressure.to_dict(), pipe_flows.to_dict(), delivery.to_dict(), leak_lps)
    if not all(isfinite(value) for values in (
        [inflow], snapshot.pressure_m.values(), snapshot.pipe_flow_lps.values(),
        snapshot.delivered_lps.values(), snapshot.leak_lps.values(),
    ) for value in values):
        raise ValueError(f"Non-finite hydraulic result at {seconds} seconds")
    if snapshot.balance_error_lps > MASS_BALANCE_TOLERANCE_LPS:
        raise ValueError(f"Hydraulic mass balance failed at {seconds} seconds: {snapshot.balance_error_lps:.6g} L/s")
    return snapshot


def simulate(network, scenario, *, state_cache=None, solver_options=None):
    """Solve 13 independent steady states in a piecewise-constant, storage-free system."""
    snapshots = []
    solved = {} if state_cache is None else state_cache
    for step in STEPS:
        area = scenario.leak_area(step)
        state = (scenario.leak_node if area else None, area,
                 *(scenario.demand_multiplier(zone, step) for zone in network.zones))
        if state not in solved:
            model = make_model(network, scenario, step)
            results = wntr.sim.WNTRSimulator(model).run_sim(convergence_error=True, solver_options=solver_options)
            snapshot = read_snapshot(network, results, seconds=0)
            if area > 0 and snapshot.leak_lps.get(scenario.leak_node, 0.0) <= 0:
                raise ValueError(f"The active leak at {scenario.leak_node} produced no discharge at step {step}")
            solved[state] = snapshot
        snapshots.append(solved[state])
    return snapshots


def validate_epanet(network, baseline, inp_path):
    model = make_model(network, HEALTHY)
    wntr.network.write_inpfile(model, str(inp_path), units="LPS", version=2.2)
    # The native toolkit creates scratch files in its working directory, even with absolute input paths.
    # Use a child process in a per-run scratch directory so concurrent runs share no working state.
    program = """
import sys
from wntr.epanet.toolkit import ENepanet

engine = ENepanet(version=2.2)
engine.ENopen(sys.argv[1], 'validation.rpt', 'validation.bin')
try:
    engine.ENsolveH()
    engine.ENsolveQ()
    engine.ENreport()
finally:
    engine.ENclose()
"""
    with TemporaryDirectory(prefix="jaldrishti-epanet-") as scratch:
        subprocess.run([sys.executable, "-c", program, str(inp_path.resolve())], cwd=scratch, check=True)
        results = wntr.epanet.io.BinFile().read(str(Path(scratch) / "validation.bin"), convergence_error=True)
    epanet_steps = [read_snapshot(network, results, step * STEP_SECONDS) for step in STEPS]
    max_pressure = max(abs(left.pressure_m[node] - right.pressure_m[node])
                       for left, right in zip(baseline, epanet_steps, strict=True) for node in network.junctions)
    max_flow = max(abs(flow - right.pipe_flow_lps[pipe])
                   for left, right in zip(baseline, epanet_steps, strict=True)
                   for pipe, flow in left.pipe_flow_lps.items())
    max_inlet = max(abs(left.flow_lps - right.flow_lps) for left, right in zip(baseline, epanet_steps, strict=True))
    if max_pressure > EPANET_PRESSURE_TOLERANCE_M or max(max_flow, max_inlet) > EPANET_FLOW_TOLERANCE_LPS:
        raise ValueError(f"EPANET and WNTR disagree: {max_pressure:.6g} m, {max_flow:.6g} L/s at a pipe, "
                         f"{max_inlet:.6g} L/s at the inlet")
    minimum_healthy_pressure = min(pressure for step in baseline for pressure in step.pressure_m.values())
    if minimum_healthy_pressure < SERVICE_PRESSURE_M:
        raise ValueError(f"Healthy model misses the {SERVICE_PRESSURE_M:g} m service target")

    return {
        "validated_steps": len(STEPS),
        "wntr_version": wntr.__version__,
        "epanet_version": "2.2",
        "minimum_healthy_pressure_m": minimum_healthy_pressure,
        "max_pressure_difference_m": max_pressure,
        "max_pipe_flow_difference_lps": max_flow,
        "max_inlet_flow_difference_lps": max_inlet,
        "max_healthy_balance_error_lps": max(step.balance_error_lps for step in [*baseline, *epanet_steps]),
        "pressure_tolerance_m": EPANET_PRESSURE_TOLERANCE_M,
        "flow_tolerance_lps": EPANET_FLOW_TOLERANCE_LPS,
        "mass_balance_tolerance_lps": MASS_BALANCE_TOLERANCE_LPS,
    }
