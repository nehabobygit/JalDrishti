"""Read the published EPANET input and independently solve its hydraulic states."""

import math
import os
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

import wntr

from ..calibration import DISCHARGE_COEFFICIENT
from ..hydraulics import MASS_BALANCE_TOLERANCE_LPS
from ..scenarios import STEPS, STEP_SECONDS


SOLVER_OPTIONS = {"MAXITER": 250, "TOL": 1e-8, "BT_START_ITER": 2}


@dataclass(frozen=True)
class State:
    pressure: dict
    flow: dict
    delivered: dict
    leak: dict
    velocity: dict


class Solver:
    def __init__(self, inp, network):
        self.inp = Path(inp).resolve()
        self.network = network
        self.cache = {}

    def model(self):
        return wntr.network.WaterNetworkModel(str(self.inp))

    def states(self, results, times, model):
        if getattr(results, "error_code", None) not in (None, 0):
            raise ValueError(f"Solver reported error {results.error_code}")
        states = []
        for time in times:
            pressure = results.node["pressure"].loc[time, list(self.network.junctions)].to_dict()
            demand = (results.node["demand"].loc[time, list(self.network.junctions)] * 1000).to_dict()
            flows = (results.link["flowrate"].loc[time] * 1000).to_dict()
            outputs = results.node.get("leak_demand")
            leak = {} if outputs is None else (outputs.loc[time, list(self.network.junctions)] * 1000).to_dict()
            velocities = {pipe: abs(flow) / 1000 / (math.pi * model.get_link(pipe).diameter ** 2 / 4)
                          for pipe, flow in flows.items()}
            state = State(pressure, flows, demand, leak, velocities)
            if not all(math.isfinite(value) for values in vars(state).values() for value in values.values()):
                raise ValueError(f"Non-finite hydraulic output at {time}s")
            states.append(state)
        return states

    def extended(self, *, engine="wntr", node=None, area=0.0, transfer_diameter=None):
        model = self.model()
        if transfer_diameter is not None:
            for _, _, pipe in self.network.graph.edges(data=True):
                if pipe["kind"] == "interzone":
                    model.get_link(pipe["pipe_id"]).diameter = transfer_diameter
        if area:
            model.get_node(node).add_leak(model, area=area, discharge_coeff=DISCHARGE_COEFFICIENT, start_time=0)
        if engine == "wntr":
            result = wntr.sim.WNTRSimulator(model).run_sim(convergence_error=True, solver_options=SOLVER_OPTIONS)
        elif engine == "epanet":
            with TemporaryDirectory(prefix="phase2-epanet-") as scratch:
                cwd = Path.cwd()
                try:
                    os.chdir(scratch)
                    result = wntr.sim.EpanetSimulator(model).run_sim(version=2.2, convergence_error=True)
                finally:
                    os.chdir(cwd)
                report = (Path(scratch) / "temp.rpt").read_text(errors="replace")
                if "System unbalanced" in report or "WARNING:" in report.upper():
                    raise ValueError("EPANET reported a hydraulic warning")
        else:
            raise ValueError(f"Unknown engine {engine}")
        return self.states(result, (step * STEP_SECONDS for step in STEPS), model)

    def solve(self, scenario, stop=None):
        history = []
        for step in STEPS:
            factors = tuple(scenario.demand_multiplier(zone, step) for zone in self.network.zones)
            area = scenario.leak_area(step) if stop is None or step < stop else 0.0
            node = scenario.leak_node if area else None
            key = (factors, node, area)
            if key not in self.cache:
                model = self.model()
                model.options.time.duration = 0
                for junction in self.network.junctions:
                    factor = factors[self.network.zones.index(self.network.graph.nodes[junction]["zone"])]
                    for demand in model.get_node(junction).demand_timeseries_list:
                        demand.pattern_name = None
                        demand.base_value *= factor
                if area:
                    model.get_node(node).add_leak(model, area=area, discharge_coeff=DISCHARGE_COEFFICIENT, start_time=0)
                results = wntr.sim.WNTRSimulator(model).run_sim(convergence_error=True, solver_options=SOLVER_OPTIONS)
                self.cache[key], = self.states(results, (0,), model)
            history.append(self.cache[key])
        return history


def zone_residuals(network, state):
    net = dict.fromkeys(network.junctions, 0.0)
    for first, second, pipe in network.graph.edges(data=True):
        flow = state.flow[pipe["pipe_id"]]
        if first in net:
            net[first] -= flow
        if second in net:
            net[second] += flow
    errors = {node: incoming - state.delivered[node] - state.leak.get(node, 0)
              for node, incoming in net.items()}
    return {zone: abs(sum(errors[node] for node in network.junctions_in(zone))) for zone in network.zones}, errors


def max_balance(network, states):
    maximum = dict(city_lps=0.0, zone_lps=0.0, node_lps=0.0)
    for state in states:
        zones, nodes = zone_residuals(network, state)
        maximum["city_lps"] = max(maximum["city_lps"], abs(sum(nodes.values())))
        maximum["zone_lps"] = max(maximum["zone_lps"], *zones.values())
        maximum["node_lps"] = max(maximum["node_lps"], *(abs(value) for value in nodes.values()))
    if max(maximum.values()) > MASS_BALANCE_TOLERANCE_LPS:
        raise ValueError(f"Hydraulic mass balance exceeds {MASS_BALANCE_TOLERANCE_LPS} L/s: {maximum}")
    return maximum


def sensors(network, state):
    return {name: state.flow[spec["pipe_id"]] if spec["kind"] == "flow" else state.pressure[spec["node_id"]]
            for name, spec in network.sensors.items()}


def pdd_fraction(pressure, minimum, required, exponent):
    return max(0, min(1, (pressure - minimum) / (required - minimum))) ** exponent
