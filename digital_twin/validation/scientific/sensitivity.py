"""One-factor hydraulic experiments and a Gaussian detectability experiment."""

import csv
import math
from collections import defaultdict
from pathlib import Path
from statistics import NormalDist

import numpy as np
import wntr

from .hydraulic_checks import G, comparison, expected_demand, head_loss, orifice, solve
from ...calibration import DISCHARGE_COEFFICIENT
from ...datasets import FLOW_NOISE_SD_LPS, PRESSURE_NOISE_SD_M
from ...hydraulics import MASS_BALANCE_TOLERANCE_LPS, SERVICE_PRESSURE_M
from ...scenarios import SCORING_STEPS


NOISE_FACTORS = (.5, 1, 2)
MONTE_CARLO_DRAWS = 100_000
Z_CRITICAL = 3


def hydraulic_sweep(inp, pipes, emitter_node, reference_area):
    baselines = {}
    first_local = pipes["local"]
    for engine in ("WNTR", "EPANET 2.2"):
        for factor, values in (
            ("local diameter", (.1, .125, .15)), ("pipe roughness", (100, 130, 150)),
            ("demand multiplier", (.75, 1, 1.25)), ("reservoir head offset", (-10, 0, 10)),
            ("relative leak opening", (.5, 1, 2)),
        ):
            for value in values:
                model = wntr.network.WaterNetworkModel(str(inp))
                # Set duration only: retain the INP's time-zero demand factors.
                model.options.time.duration = 0
                if factor == "local diameter":
                    for name in pipes["local_pipes"]:
                        model.get_link(name).diameter = value
                if factor == "pipe roughness":
                    for _, pipe in model.pipes():
                        pipe.roughness = value
                if factor == "demand multiplier":
                    # WNTR 1.5.0 does not apply the global multiplier in all paths.
                    # A change to each declared demand is identical for both solvers.
                    for _, node in model.junctions():
                        for demand in node.demand_timeseries_list:
                            demand.base_value *= value
                if factor == "reservoir head offset":
                    for _, reservoir in model.reservoirs():
                        reservoir.base_head += value
                area = reference_area * value if factor == "relative leak opening" else 0
                if area:
                    add_emitter(model, engine, emitter_node, area)
                try:
                    result = solve(model, engine)
                except (RuntimeError, ValueError) as exc:
                    yield {**comparison("solver convergence", factor, engine, 0, "network", "binary", 1, 0, 0,
                                        evidence=str(exc)),
                           **sweep_metadata(factor, value, None, None, area)}
                    continue

                p = result.node["pressure"].loc[0, model.junction_name_list]
                flows = result.link["flowrate"].loc[0]
                demand = result.node["demand"].loc[0, model.junction_name_list]
                supply = -math.fsum(result.node["demand"].loc[0, model.reservoir_name_list])
                requested = math.fsum(expected_demand(node, 0, model.options.hydraulic) for _, node in model.junctions())
                leak = emitter_discharge(model, result, engine, emitter_node) if area else 0
                if factor == "local diameter" and value == .125:
                    baselines[engine] = p
                metadata = sweep_metadata(factor, value, p, supply, area, leak, demand, engine)
                evidence = "Independent single-factor perturbation at minute 0, all other city inputs kept fixed"
                yield {**comparison("solver convergence", factor, engine, 0, "network", "binary", 1, 1, 0,
                                    evidence=evidence), **metadata}
                yield {**comparison("whole network mass closure", factor, engine, 0, "network", "L/s",
                                    (math.fsum(demand) + (leak if engine == "WNTR" else 0)) * 1000,
                                    supply * 1000, MASS_BALANCE_TOLERANCE_LPS, evidence=evidence), **metadata}
                if area:
                    target = orifice(area, DISCHARGE_COEFFICIENT, p[emitter_node])
                    yield {**comparison("leak discharge response", factor, engine, 0, emitter_node, "L/s",
                                        target * 1000, leak * 1000, 5e-5, .001, evidence=evidence), **metadata}
                if factor == "demand multiplier":
                    yield {**comparison("fully pressurised demand response", factor, engine, 0, "network", "L/s",
                                        requested * 1000, math.fsum(demand) * 1000, .01, evidence=evidence), **metadata}
                if factor == "reservoir head offset":
                    residual = max(abs(p - baselines[engine] - value))
                    yield {**comparison("uniform head translation residual", factor, engine, 0, "network", "m",
                                        0, residual, .002, evidence=evidence), **metadata}
                if factor in {"local diameter", "pipe roughness"}:
                    pipe = model.get_link(first_local)
                    q = flows[first_local]
                    heads = result.node["head"].loc[0]
                    target = head_loss(q, pipe.length, pipe.diameter, pipe.roughness, pipe.minor_loss)
                    actual = heads[pipe.start_node_name] - heads[pipe.end_node_name]
                    yield {**comparison("friction response", factor, engine, 0, first_local, "m", target, actual,
                                        .0002, .005, evidence=evidence), **metadata}


def add_emitter(model, engine, node_name, area):
    node = model.get_node(node_name)
    if engine == "WNTR":
        node.add_leak(model, area=area, discharge_coeff=DISCHARGE_COEFFICIENT, start_time=0)
    else:
        model.options.hydraulic.emitter_exponent = .5
        node.emitter_coefficient = DISCHARGE_COEFFICIENT * area * math.sqrt(2 * G)


def emitter_discharge(model, result, engine, name):
    if engine == "WNTR":
        return result.node["leak_demand"].at[0, name]
    if result.node["pressure"].at[0, name] < model.options.hydraulic.required_pressure:
        raise ValueError("EPANET emitter subtraction requires fully pressurised demand")
    return result.node["demand"].at[0, name] - expected_demand(model.get_node(name), 0, model.options.hydraulic)


def sweep_metadata(factor, value, p, supply, area, leak=None, demand=None, engine=None):
    return {"factor": factor, "level": value, "min_pressure_m": p.min() if p is not None else None,
            "max_pressure_m": p.max() if p is not None else None,
            "junctions_below_12m": (p < SERVICE_PRESSURE_M).sum() if p is not None else None,
            "supply_lps": supply * 1000 if supply is not None else None, "area_m2": area,
            "leak_lps": leak * 1000 if leak is not None else None,
            "delivered_lps": (math.fsum(demand) - (leak if engine == "EPANET 2.2" else 0)) * 1000
            if demand is not None else None,
            "template_profile": None, "noise_score_d": None, "gaussian_samples": None}


def noise_sweep(bundle: Path, sensor_specs):
    rng = np.random.default_rng(6079)
    draws = np.sort(rng.standard_normal(MONTE_CARLO_DRAWS))
    gaussian = NormalDist()
    alpha = gaussian.cdf(-Z_CRITICAL)
    per_candidate = defaultdict(list)
    with (bundle / "pressure_signatures.csv").open(encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            if int(row["step"]) in SCORING_STEPS:
                per_candidate[row["candidate_id"]].append(row)
    if len(per_candidate) != 72 or any(len(rows) != len(SCORING_STEPS) for rows in per_candidate.values()):
        raise ValueError("Expected all 72 validated public candidate signatures across six scoring steps")
    for factor in NOISE_FACTORS:
        meta = sweep_metadata("sensor noise factor", factor, None, None, None)
        meta["gaussian_samples"] = MONTE_CARLO_DRAWS
        yield {**noise_row(draws, "reference false-alarm probability", "one fixed test", "", 0, alpha), **meta}
        for candidate, rows in per_candidate.items():
            zone = rows[0]["zone"]
            local = [name for name, spec in sensor_specs.items() if spec["zone"] == zone]
            flow = [float(row[name]) / (factor * FLOW_NOISE_SD_LPS) for row in rows for name in local
                    if sensor_specs[name]["kind"] == "flow"]
            heads = [float(row[name]) / (factor * PRESSURE_NOISE_SD_M) for row in rows for name in local
                     if sensor_specs[name]["kind"] == "pressure"]
            for method, score in (
                ("best single feeder sample", max(map(abs, flow))),
                ("best single pressure sample", max(map(abs, heads))),
                ("known-template flow window", math.hypot(*flow)),
                ("known-template flow and pressure window", math.hypot(*flow, *heads)),
            ):
                row = noise_row(draws, "fixed-template detection probability", method, candidate, score,
                                gaussian.cdf(score - Z_CRITICAL))
                yield {**row, **meta, "template_profile": rows[0]["profile"], "noise_score_d": score}


def noise_row(draws, test, case, asset, score, expected):
    # A matched-filter score with independent normal residuals is exactly N(d,1).
    count = len(draws)
    actual = (count - draws.searchsorted(Z_CRITICAL - score, side="right")) / count
    tolerance = max(2 / count, 4 * math.sqrt(expected * (1 - expected) / count))
    return comparison(test, case, "Gaussian model / Monte Carlo", None, asset, "probability", expected,
                      actual, tolerance, evidence="One-sided 3-sigma cutoff; fixed known candidate and exact baseline")
