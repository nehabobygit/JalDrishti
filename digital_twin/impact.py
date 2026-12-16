"""Compute volume and service impact for a caller's flagged intervals."""

from dataclasses import dataclass
from math import isfinite

from .hydraulics import SERVICE_PRESSURE_M
from .scenarios import LAST_STEP, STEP_SECONDS


@dataclass(frozen=True)
class Impact:
    unexplained_litres: float | None
    affected_nodes: tuple[str, ...]
    valid_flow_intervals: int
    valid_service_intervals: int
    flow_gap_steps: tuple[int, ...]
    pressure_gap_steps: tuple[int, ...]


def newly_low_nodes(healthy, candidate):
    return {node for node, head in healthy.items() if head >= SERVICE_PRESSURE_M > candidate[node]}


def valid(value):
    return value is not None and isfinite(value)


def calculate_impact(observed_flow, healthy_flow, healthy_heads, candidate_heads, flagged_steps):
    """Inputs are mappings keyed by five-minute step. Flow is L/s and pressure head is m."""
    steps = set(flagged_steps)
    if any(type(step) is not int or not 0 <= step < LAST_STEP for step in steps):
        raise ValueError("Flagged intervals must start at steps 0 through 11")

    litres = 0.0
    affected = set()
    flow_gaps = []
    pressure_gaps = []
    for step in sorted(steps):
        observed = observed_flow.get(step)
        expected = healthy_flow.get(step)
        if valid(observed) and valid(expected):
            litres += max(0.0, observed - expected) * STEP_SECONDS
        else:
            flow_gaps.append(step)

        healthy = healthy_heads.get(step, {})
        candidate = candidate_heads.get(step, {})
        if not healthy or healthy.keys() != candidate.keys() or not all(
            valid(healthy[node]) and valid(candidate[node]) for node in healthy
        ):
            pressure_gaps.append(step)
        else:
            affected.update(newly_low_nodes(healthy, candidate))

    valid_flow = len(steps) - len(flow_gaps)
    return Impact(litres if valid_flow else None, tuple(sorted(affected)), valid_flow,
                  len(steps) - len(pressure_gaps), tuple(flow_gaps), tuple(pressure_gaps))
