"""Distributed example and blind scenarios for the expanded network."""

from dataclasses import replace

from ..scenarios import HEALTHY, NORMAL, use_reference_leak


def examples(network, profiles):
    cases = [("city-normal", "", NORMAL), ("city-refill", "", HEALTHY)]
    for zone in network.zones:
        gauges = network.sensors_in(zone)
        first, second = network.unmonitored_in(zone)
        cases.extend([
            (f"city-{zone}-spike", zone, replace(HEALTHY, kind="consumption_spike", spike_zone=zone, spike_scale=.35)),
            (f"city-{zone}-gradual", zone, use_reference_leak(replace(
                HEALTHY, kind="gradual", leak_node=first, leak_ramp_steps=3), profiles["minor_service"])),
            (f"city-{zone}-sudden", zone, use_reference_leak(replace(
                HEALTHY, kind="sudden", leak_node=second), profiles["major"])),
            (f"city-{zone}-offline", zone, replace(HEALTHY, kind="pressure_outage", offline_sensor=gauges[2],
                                                   offline_start=3, offline_steps=6)),
        ])
    return cases


def blind_cases(network, profiles, rng):
    zones = list(network.zones)
    rng.shuffle(zones)
    definitions = (
        ("normal", None, False), ("consumption_spike", None, False), ("gradual", "minor_service", False),
        ("sudden", "major", False), ("refill", None, False), ("gradual", "minor_joint", False),
        ("normal", None, False), ("consumption_spike", None, False), ("sudden", "moderate", False),
        ("gradual", "moderate", False), ("sudden", "major", True), ("refill", None, True),
    )
    selected = []
    for index, (kind, leak, offline) in enumerate(definitions):
        zone = zones[index % len(zones)]
        case = replace(HEALTHY, kind=kind, base_scale=rng.uniform(.95, 1.07), refill_scale=0 if kind == "normal" else
                       rng.uniform(.30, .55), refill_steps=rng.randint(4, 6), noise_seed=rng.getrandbits(63))
        if kind == "consumption_spike":
            case = replace(case, spike_zone=zone, spike_scale=rng.uniform(.20, .50), spike_start=rng.randint(3, 6))
        if leak:
            case = use_reference_leak(replace(case, leak_node=rng.choice(network.unmonitored_in(zone)),
                                             leak_start=rng.randint(3, 6),
                                             leak_ramp_steps=rng.randint(2, 4) if kind == "gradual" else 1), profiles[leak])
        if offline:
            case = replace(case, offline_sensor=rng.choice(network.sensors_in(zone)[1:]), offline_start=rng.randint(2, 5),
                           offline_steps=rng.randint(4, 7))
        scope = zone if leak or offline or kind == "consumption_spike" else "citywide"
        selected.append((f"r{rng.getrandbits(64):016x}", scope, case))
    rng.shuffle(selected)
    if len({run for run, _, _ in selected}) != len(selected):
        raise ValueError("Generated duplicate blind run IDs")
    return selected
