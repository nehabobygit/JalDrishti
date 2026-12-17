"""Offline comparison of full-pipe friction models on the public citywide twin."""

import argparse
import csv
import math
from pathlib import Path

import wntr

from .__main__ import HERE, LEAK_NODE, write_table
from .hydraulic_checks import (expected_demand, head_loss, mass_rows, orifice, solve,
                               tighten_epanet_convergence, velocity)
from .sensitivity import add_emitter
from ..__main__ import DEFAULT_BUNDLE
from ...calibration import DISCHARGE_COEFFICIENT, physical_leak_profiles
from ...references import load_references


ENGINE = "EPANET 2.2"
STEPS = tuple(range(0, 3601, 300))
NU_WATER = 1.1e-5 * 0.3048 ** 2  # EPANET reference viscosity, m²/s.
G_EPANET = 32.2 * 0.3048  # EPANET pipe resistance convention, m/s².
MATERIALS = {
    "plastic": 0.005 * 0.3048,
    "steel": 0.15 * 0.3048,
    "cast_iron": 0.85 * 0.3048,
}  # EPA Table 3.2 in thousandths of a foot, converted here to mm.


def regime(reynolds):
    if reynolds < 2000:
        return "laminar"
    if reynolds < 4000:
        return "transitional"
    return "turbulent"


def swamee_jain(reynolds, relative_roughness):
    return 0.25 / math.log10(relative_roughness / 3.7 + 5.74 / reynolds ** 0.9) ** 2


def friction_factor(reynolds, relative_roughness):
    """Darcy factor, with the EPA transition cubic expressed in Hermite form."""
    if reynolds == 0:
        return None
    if reynolds < 2000:
        return 64 / reynolds
    if reynolds >= 4000:
        return swamee_jain(reynolds, relative_roughness)

    # Match f and df/dRe at both ends of the transition.
    low = 64 / 2000
    high = swamee_jain(4000, relative_roughness)
    y = relative_roughness / 3.7 + 5.74 / 4000 ** 0.9
    high_slope = 0.45 * 5.74 / (4000 ** 1.9 * math.log(10) * y * math.log10(y) ** 3)
    t = (reynolds - 2000) / 2000
    return ((1 + 2 * t) * (1 - t) ** 2 * low
            - t * (1 - t) ** 2 * low
            + t ** 2 * (3 - 2 * t) * high
            + t ** 2 * (t - 1) * 2000 * high_slope)


def darcy_loss(flow, length, diameter, roughness, minor_loss, viscosity):
    """Signed loss in m and dimensionless Darcy factor, using SI inputs."""
    speed = velocity(flow, diameter)
    factor = friction_factor(speed * diameter / viscosity, roughness / diameter)
    if factor is None:
        return 0.0, None
    drop = (factor * length / diameter + minor_loss) * speed ** 2 / (2 * G_EPANET)
    return math.copysign(drop, flow), factor


def solve_case(inp, case, area, roughness_mm=None):
    model = wntr.network.WaterNetworkModel(str(inp))
    hyd = model.options.hydraulic
    if (hyd.headloss, hyd.inpfile_units, len(model.junction_name_list), len(model.pipe_name_list)) != (
            "H-W", "LPS", 45, 65):
        raise ValueError("Unexpected public citywide INP or model units")
    if roughness_mm is not None:
        hyd.headloss = "D-W"
        for _, pipe in model.pipes():
            pipe.roughness = roughness_mm / 1000
    if area:
        add_emitter(model, ENGINE, LEAK_NODE, area)
    # Apply the same convergence diagnostic to both equations in memory.
    tighten_epanet_convergence(model)
    result = solve(model, ENGINE)
    checks = list(mass_rows(model, result, case, ENGINE))
    if tuple(result.link["flowrate"].index) != STEPS or any(row["status"] == "FAIL" for row in checks):
        raise ValueError(f"Unexpected times or mass balance failure for {case}, {roughness_mm}")
    continuity = max(row["absolute_error"] for row in checks)
    print(f"{case}, {hyd.headloss} {roughness_mm}: 13 steps, max balance error {continuity:.6g} L/s")
    return model, result


def reynolds_rows(case, material, roughness_mm, model, result, kinds):
    viscosity = NU_WATER * model.options.hydraulic.viscosity
    for step, (time, flows) in enumerate(result.link["flowrate"].iterrows()):
        for name, pipe in model.pipes():
            flow = float(flows[name])
            speed = velocity(flow, pipe.diameter)
            reynolds = speed * pipe.diameter / viscosity
            yield {
                "case": case, "step": step, "time_s": time, "headloss_model": model.options.hydraulic.headloss,
                "material_assumption": material, "darcy_roughness_mm": roughness_mm,
                "pipe_id": name, "kind": kinds[name], "start_node": pipe.start_node_name,
                "end_node": pipe.end_node_name, "length_m": pipe.length, "diameter_m": pipe.diameter,
                "flow_lps": 1000 * flow, "speed_m_s": speed, "kinematic_viscosity_m2_s": viscosity,
                "reynolds": reynolds, "regime": regime(reynolds),
                "open": bool(result.link["status"].at[time, name]),
            }


def comparison_row(case, material, roughness_mm, time, asset, metric, unit, hw, dw, *,
                   hw_expected=None, dw_at_hw_flow=None, dw_expected=None, factor=None,
                   hw_factor_dw=None, tolerance=None, status=None):
    values = (hw, dw, hw_expected, dw_at_hw_flow, dw_expected, factor, hw_factor_dw)
    if any(value is not None and not math.isfinite(value) for value in values):
        raise ValueError(f"Non-finite {metric} for {case}, {material}, {asset}")
    hw_error = abs(hw - hw_expected) if hw_expected is not None else None
    dw_error = abs(dw - dw_expected) if dw_expected is not None else None
    hw_limit = tolerance(hw_expected) if hw_error is not None else None
    dw_limit = tolerance(dw_expected) if dw_error is not None else None
    if status is None:
        tests = [(error, limit) for error, limit in ((hw_error, hw_limit), (dw_error, dw_limit))
                 if error is not None]
        status = ("PASS" if all(error <= limit for error, limit in tests) else "FAIL") if tests else "COMPARISON"
    delta = dw - hw
    return {
        "case": case, "material_assumption": material, "darcy_roughness_mm": roughness_mm,
        "step": time // 300 if time is not None else None, "time_s": time, "asset": asset,
        "metric": metric, "unit": unit, "hw_solver": hw, "dw_solver": dw, "dw_minus_hw": delta,
        "dw_minus_hw_pct_of_abs_hw": 100 * delta / abs(hw) if hw else None,
        "hw_manual_at_hw_state": hw_expected, "dw_manual_at_hw_flow": dw_at_hw_flow,
        "dw_manual_at_dw_state": dw_expected, "dw_friction_factor_at_hw_flow": hw_factor_dw,
        "dw_friction_factor_at_dw_flow": factor,
        "hw_formula_abs_error": hw_error, "dw_formula_abs_error": dw_error,
        "hw_formula_rel_error_pct": 100 * hw_error / abs(hw_expected) if hw_expected else None,
        "dw_formula_rel_error_pct": 100 * dw_error / abs(dw_expected) if dw_expected else None,
        "hw_error_tolerance": hw_limit, "dw_error_tolerance": dw_limit, "status": status,
    }


def emitter_flow(model, result, time, area):
    pressure = float(result.node["pressure"].at[time, LEAK_NODE])
    hyd = model.options.hydraulic
    if pressure < hyd.required_pressure:
        raise ValueError("Cannot subtract full service demand at an undersupplied emitter")
    service = expected_demand(model.get_node(LEAK_NODE), time, hyd)
    actual = (float(result.node["demand"].at[time, LEAK_NODE]) - service) * 1000
    return actual, orifice(area, DISCHARGE_COEFFICIENT, pressure) * 1000


def model_comparison(case, area, material, roughness_mm, hw_run, dw_run):
    hw_model, hw = hw_run
    dw_model, dw = dw_run
    viscosity = NU_WATER * dw_model.options.hydraulic.viscosity
    hw_losses, dw_losses = [], []
    for time in STEPS:
        def row(asset, metric, unit, hw_value, dw_value, **kwargs):
            return comparison_row(case, material, roughness_mm, time, asset, metric, unit,
                                  hw_value, dw_value, **kwargs)

        for name, pipe in hw_model.pipes():
            q_hw = float(hw.link["flowrate"].at[time, name])
            q_dw = float(dw.link["flowrate"].at[time, name])
            yield row(name, "signed pipe flow", "L/s", q_hw * 1000, q_dw * 1000)
            geometry = pipe.length, pipe.diameter
            roughness = dw_model.get_link(name).roughness
            first, last = pipe.start_node_name, pipe.end_node_name
            h_hw, h_dw = (float(engine.node["head"].at[time, first])
                          - float(engine.node["head"].at[time, last]) for engine in (hw, dw))
            hw_open, dw_open = (bool(engine.link["status"].at[time, name]) for engine in (hw, dw))
            hw_expected = head_loss(q_hw, *geometry, pipe.roughness, pipe.minor_loss) if hw_open else None
            fixed, fixed_f = darcy_loss(q_hw, *geometry, roughness, pipe.minor_loss, viscosity)
            trial, trial_f = darcy_loss(q_dw, *geometry, roughness, pipe.minor_loss, viscosity)
            yield row(name, "signed pipe head loss", "m", h_hw, h_dw,
                      hw_expected=hw_expected, dw_at_hw_flow=fixed if hw_open else None,
                      dw_expected=trial if dw_open else None, hw_factor_dw=fixed_f if hw_open else None,
                      factor=trial_f if dw_open else None, tolerance=lambda value: max(0.0004, 0.005 * abs(value)),
                      status="CLOSED" if not (hw_open or dw_open) else None)
        for name in hw_model.junction_name_list:
            yield row(name, "junction pressure head", "m", float(hw.node["pressure"].at[time, name]),
                      float(dw.node["pressure"].at[time, name]))
        supply_hw, supply_dw = (
            -1000 * math.fsum(result.node["demand"].loc[time, hw_model.reservoir_name_list])
            for result in (hw, dw)
        )
        yield row("all reservoirs", "net supply", "L/s", supply_hw, supply_dw)
        if area:
            leak_hw, expected_hw = emitter_flow(hw_model, hw, time, area)
            leak_dw, expected_dw = emitter_flow(dw_model, dw, time, area)
            hw_losses.append(leak_hw)
            dw_losses.append(leak_dw)
            yield row(LEAK_NODE, "emitter discharge", "L/s", leak_hw, leak_dw,
                      hw_expected=expected_hw, dw_expected=expected_dw,
                      tolerance=lambda value: max(0.00005, 0.001 * abs(value)))
    if area:
        yield comparison_row(case, material, roughness_mm, None, LEAK_NODE, "one-hour leak volume", "L",
                             300 * math.fsum(hw_losses[:-1]), 300 * math.fsum(dw_losses[:-1]))


def run(output):
    from .darcy_figures import plot

    inp = DEFAULT_BUNDLE / "healthy.inp"
    with (DEFAULT_BUNDLE / "pipes.csv").open(encoding="utf-8", newline="") as stream:
        kinds = {row["pipe_id"]: row["kind"] for row in csv.DictReader(stream)}
    profiles = physical_leak_profiles(load_references(), 30)
    cases = {"healthy": 0, "minor_service": profiles["minor_service"].area_m2, "major": profiles["major"].area_m2}
    reynolds, comparisons = [], []
    for case, area in cases.items():
        print(f"{case}: emitter area {area:.10g} m²")
        hw = solve_case(inp, case, area)
        reynolds.extend(reynolds_rows(case, "published_C", None, *hw, kinds))
        for material, roughness_mm in MATERIALS.items():
            dw = solve_case(inp, case, area, roughness_mm)
            reynolds.extend(reynolds_rows(case, material, roughness_mm, *dw, kinds))
            comparisons.extend(model_comparison(case, area, material, roughness_mm, hw, dw))
    write_table(output / "reynolds_analysis.csv", reynolds)
    write_table(output / "friction_model_comparison.csv", comparisons)
    plot(output, reynolds, comparisons)
    failures = sum(row["status"] == "FAIL" for row in comparisons)
    print(f"{len(reynolds):,} Reynolds rows, {len(comparisons):,} comparison rows, {failures} formula failures.")
    return int(bool(failures))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=HERE)
    folder = parser.parse_args().output.resolve()
    folder.mkdir(parents=True, exist_ok=True)
    raise SystemExit(run(folder))
