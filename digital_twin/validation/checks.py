"""Validation arithmetic with explicit SI units and interval boundaries."""

import math

from ..scenarios import LAST_STEP, STEP_SECONDS


def rate_lps(value, unit):
    return value * {"m³/s": 1000, "L/s": 1, "L/min": 1 / 60, "L/h": 1 / 3600,
                    "MLD": 1_000_000 / 86_400, "L/day": 1 / 86_400, "L/5min": 1 / 300}[unit]


def head_bar(metres):
    return metres * 1000 * 9.80665 / 100_000


def valued_loss(rates, cost_per_kl, seconds=STEP_SECONDS):
    """Integrate rates applying a left-endpoint hold. Hour/day are constant-rate extrapolations."""
    rates = tuple(rates)
    litres = math.fsum(rates) * seconds
    average = math.fsum(rates) / len(rates) if rates else 0.0
    volumes = {"physical_litres_30min": litres, "litres_per_minute": average * 60,
               "litres_per_hour": average * 3600, "litres_per_day_if_sustained": average * 86_400}
    return {**volumes, "physical_cost_inr_30min": litres * cost_per_kl / 1000,
            "cost_inr_per_minute": volumes["litres_per_minute"] * cost_per_kl / 1000,
            "cost_inr_per_hour": volumes["litres_per_hour"] * cost_per_kl / 1000,
            "cost_inr_per_day_if_sustained": volumes["litres_per_day_if_sustained"] * cost_per_kl / 1000}


def finite(value):
    return value is not None and math.isfinite(value)


def impact(before, after, expected_feed, observed_feed, steps, nodes, threshold):
    """Independently apply the replay impact contract to valid interval starts."""
    if any(type(index) is not int or not 0 <= index < LAST_STEP for index in steps):
        raise ValueError("Impact requires interval starts 0–11")
    volumes, flow_gaps, head_gaps = [], [], []
    affected = set()
    for index in sorted(set(steps)):
        expected, observed = expected_feed.get(index), observed_feed.get(index)
        if finite(expected) and finite(observed):
            volumes.append(max(0.0, observed - expected) * STEP_SECONDS)
        else:
            flow_gaps.append(index)
        readings = [(before.get(index, {}).get(node), after.get(index, {}).get(node)) for node in nodes]
        if not readings or not all(finite(left) and finite(right) for left, right in readings):
            head_gaps.append(index)
            continue
        affected.update(node for node, (left, right) in zip(nodes, readings, strict=True) if left >= threshold > right)
    return math.fsum(volumes) if volumes else None, tuple(sorted(affected)), tuple(flow_gaps), tuple(head_gaps)


def unit_rows():
    from ..calibration import sustained_loss
    from ..references import flow_lps

    vectors = [
        ("m³/s to L/s", "0.012 m³/s", rate_lps(.012, "m³/s"), 12, "L/s"),
        ("L/min to L/s", "120 L/min", rate_lps(120, "L/min"), 2, "L/s"),
        ("L/hour to L/s", "410 L/h", rate_lps(410, "L/h"), 41 / 360, "L/s"),
        ("MLD to L/s", "1 MLD", rate_lps(1, "MLD"), 625 / 54, "L/s"),
        ("daily local reference demand to L/s", "1200 × 65 L/day", rate_lps(78_000, "L/day"), 65 / 72, "L/s"),
        ("pressure head to bar", "85 m at 1000 kg/m³ and standard gravity", head_bar(85), 8.3356525, "bar"),
        ("five-minute volume to L/s", "300 L/5min", rate_lps(300, "L/5min"), 1, "L/s"),
        ("published MLD conversion", "1 MLD", flow_lps(1, "MLD"), 625 / 54, "L/s"),
        ("published hourly conversion", "410 L/h", flow_lps(410, "L/h"), 41 / 360, "L/s"),
        ("published interval conversion", "300 L/5min", flow_lps(300, "L/5min"), 1, "L/s"),
    ]
    loss = valued_loss([.125] * 6, 28)
    published = sustained_loss(.125, 28)
    vectors.extend((f"loss: {key}", "0.125 L/s at INR 28/kL", loss[key], value, unit)
                   for key, value, unit in [
                       ("physical_litres_30min", 225, "L"), ("physical_cost_inr_30min", 6.3, "INR"),
                       ("litres_per_minute", 7.5, "L/min"), ("litres_per_hour", 450, "L/h"),
                       ("litres_per_day_if_sustained", 10800, "L/day"), ("cost_inr_per_minute", .21, "INR/min"),
                       ("cost_inr_per_hour", 12.6, "INR/h"), ("cost_inr_per_day_if_sustained", 302.4, "INR/day")])
    vectors.extend((f"published loss: {key}", "0.125 L/s at INR 28/kL", value, loss[key],
                    "INR" if key.startswith("cost") else "L") for key, value in published.items())
    return [{"check": name, "input": supplied, "actual": actual, "expected": expected, "unit": unit,
             "status": "pass" if math.isclose(actual, expected, abs_tol=1e-12, rel_tol=1e-12) else "fail"}
            for name, supplied, actual, expected, unit in vectors]
