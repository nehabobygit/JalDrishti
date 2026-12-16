"""Documented local demand allocation and source-rate scenario parameters."""

from dataclasses import dataclass
from decimal import Decimal
from math import isfinite, sqrt

from .references import CONSUMPTION_CATEGORIES, SECONDS_PER_DAY, flow_lps


CATEGORIES = ("domestic", "non_domestic", "industrial")
DISCHARGE_COEFFICIENT = 0.75
GRAVITY_M_S2 = 9.80665
PHYSICAL_REFERENCES = (
    ("minor_service", "minor", "Disconnected household service borepoint"),
    ("minor_joint", "minor", "Contamination-related joint or borepoint"),
    ("moderate", "moderate", "Other joints, tees, valves and household connections"),
    ("major", "major", "End caps and major leaks"),
)


@dataclass(frozen=True)
class LeakProfile:
    name: str
    severity: str
    source: object
    measured_sample: object
    nominal_lps: float
    area_m2: float
    reference_pressure_m: float

    def document(self, cost):
        return {"profile": self.name, "severity": self.severity, "mean_savings_source": self.source.document(),
                "case_study_measured_count": int(self.measured_sample.value),
                "sample_count_source": self.measured_sample.document(),
                "nominal_flow_lps": self.nominal_lps, "assumed_reference_pressure_m": self.reference_pressure_m,
                "discharge_coefficient": DISCHARGE_COEFFICIENT, "simulated_opening_m2": self.area_m2,
                "nominal_sustained_loss": sustained_loss(self.nominal_lps, cost)}


def sustained_loss(flow, cost_per_kl):
    if not isfinite(flow) or flow < 0 or not isfinite(cost_per_kl) or cost_per_kl < 0:
        raise ValueError("Physical discharge and unit cost must be finite and nonnegative")
    return {"litres_per_minute": flow * 60, "litres_per_hour": flow * 3600,
            "litres_per_day_if_sustained": flow * SECONDS_PER_DAY,
            "cost_inr_per_minute": flow * 60 / 1000 * cost_per_kl,
            "cost_inr_per_hour": flow * 3600 / 1000 * cost_per_kl,
            "cost_inr_per_day_if_sustained": flow * SECONDS_PER_DAY / 1000 * cost_per_kl}


def opening_for_rate(nominal_lps, pressure_m):
    if not isfinite(pressure_m) or not isfinite(nominal_lps) or min(pressure_m, nominal_lps) <= 0:
        raise ValueError("Positive reference pressure and nominal physical leak rate are required")
    return nominal_lps / 1000 / (DISCHARGE_COEFFICIENT * sqrt(2 * GRAVITY_M_S2 * pressure_m))


def physical_leak_profiles(references, pressure_m):
    profiles = {}
    for name, severity, category in PHYSICAL_REFERENCES:
        source = references.require("case_study", category, "mean_rate", "L/h")
        sample = references.require("case_study", category, "measured", "count")
        if "Physical loss scenario reference" not in source.note or "Billing" in source.note or sample.value <= 0:
            raise ValueError(f"Unverified physical-loss classification or empty sample for {category}")
        nominal = flow_lps(source.value, source.unit)
        for metric, unit in (("mean_rate", "L/s"), ("volume_per_interval", "L/5min")):
            equivalent = references.require("case_study", category, metric, unit)
            if abs(flow_lps(equivalent.value, unit) - nominal) > Decimal("0.000002"):
                raise ValueError(f"Conflicting rate conversions for {category}")
        profiles[name] = LeakProfile(name, severity, source, sample, float(nominal),
                                     opening_for_rate(float(nominal), pressure_m), pressure_m)
    return profiles


def normalized_weights(raw, junctions, category):
    if not isinstance(raw, dict) or raw.keys() - set(junctions) or any(
        not isfinite(value) or value < 0 for value in raw.values()
    ):
        raise ValueError(f"Invalid {category} weights or unknown junction IDs")
    values = {node: Decimal(str(raw.get(node, 0))) for node in junctions}
    total = sum(values.values())
    if total <= 0:
        raise ValueError(f"Supply positive weights for {category}")
    return {node: value / total for node, value in values.items()}


def allocate_demand(network, references):
    """Scale the reported metered category mix from a local domestic consumption proxy."""
    config = network.site["demand_profile"]
    population = references.require("system", "Present population served", "served_population", "million people")
    consumption = references.require("system", "Average per capita consumption", "per_capita_consumption", "L/person/day")
    categories = [references.require("consumption", name, "consumption", "ML") for name in CONSUMPTION_CATEGORIES]
    residents = config["assumed_residents"]
    served_population = population.value * 1_000_000
    if type(residents) is not int or not 0 < residents < served_population:
        raise ValueError("The assumed catchment population must be positive and smaller than the served population")
    if consumption.value <= 0 or categories[0].value <= 0:
        raise ValueError("Per-capita consumption and reported domestic volume must be positive")

    domestic, non_domestic, partial, industrial = (row.value for row in categories)
    domestic_lpd = residents * consumption.value
    totals = dict(zip(CATEGORIES, (domestic_lpd, domestic_lpd * (non_domestic + partial) / domestic,
                                  domestic_lpd * industrial / domestic), strict=True))
    junctions = network.junctions
    supplied_weights = {
        "domestic": config.get("domestic_weights", {node: 1 for node in junctions}),
        "non_domestic": config["non_domestic_weights"], "industrial": config["industrial_weights"],
    }
    weights = {name: normalized_weights(supplied_weights[name], junctions, name) for name in CATEGORIES}
    details = []
    for node in junctions:
        allocation = {name: float(totals[name] * weights[name][node] / SECONDS_PER_DAY) for name in CATEGORIES}
        network.graph.nodes[node]["demand_by_category_lps"] = allocation
        network.graph.nodes[node]["base_demand_lps"] = sum(allocation.values())
        details.append({"node_id": node, **{f"{name}_lps": value for name, value in allocation.items()},
                        "total_lps": sum(allocation.values()),
                        **{f"{name}_weight": float(weights[name][node]) for name in CATEGORIES}})

    assumptions = {"assumed_neighbourhood_residents": residents, "local_fraction_of_undated_served_population":
                   float(Decimal(residents) / served_population), "demand_lpd_by_category":
                   {name: float(value) for name, value in totals.items()}, "normal_total_lps":
                   float(sum(totals.values()) / SECONDS_PER_DAY), "per_capita_reference_lpd": float(consumption.value),
                   "source_rows": [row.document() for row in (population, consumption, *categories)],
                   "assumptions": ["The site population and junction weights are design assumptions.",
                                   "Use the undated per-capita consumption as a domestic proxy.",
                                   "Scale non-domestic plus partial non-domestic and industrial grouped volumes as ratios to domestic.",
                                   "The category volumes have no known period. Only ratios are transferred.",
                                   "Every demand category uses the same simulated time multiplier."]}
    return details, assumptions
