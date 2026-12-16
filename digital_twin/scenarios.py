"""Supply, leak, and sensor conditions used to drive hydraulic solves."""

from dataclasses import dataclass, replace

from .network import PRESSURE_SENSORS


STEP_SECONDS = 300
LAST_STEP = 12
STEPS = range(LAST_STEP + 1)
SCORING_STEPS = range(4, 10)


@dataclass(frozen=True)
class Scenario:
    kind: str
    base_scale: float = 1.0
    refill_scale: float = 0.0
    refill_start: int = 0
    refill_steps: int = 5
    spike_zone: str = ""
    spike_start: int = 4
    spike_steps: int = 2
    spike_scale: float = 0.0
    leak_node: str = ""
    leak_start: int = 4
    leak_ramp_steps: int = 1
    leak_area_m2: float = 0.0
    offline_sensor: str = ""
    offline_start: int = 0
    offline_steps: int = 0
    noise_seed: int | None = None
    leak_basis: str = "none"
    leak_profile: str = ""
    nominal_leak_lps: float | None = None

    def demand_multiplier(self, zone, step):
        refill_elapsed = step - self.refill_start
        refill = 0.0
        if 0 <= refill_elapsed < self.refill_steps:
            refill = self.refill_scale * (1 - refill_elapsed / self.refill_steps)
        spike = 0.0
        if zone == self.spike_zone and self.spike_start <= step < self.spike_start + self.spike_steps:
            spike = self.spike_scale
        return self.base_scale + refill + spike

    def leak_area(self, step):
        if step < self.leak_start:
            return 0.0
        fraction = min(1.0, (step - self.leak_start + 1) / self.leak_ramp_steps)
        return self.leak_area_m2 * fraction

    def missing_sensor(self, step):
        if self.offline_start <= step < self.offline_start + self.offline_steps:
            return self.offline_sensor
        return ""


HEALTHY = Scenario("healthy_refill", refill_scale=0.40)
NORMAL = Scenario("normal")
EXAMPLES = {
    "example-normal": NORMAL,
    "example-refill": Scenario("refill", refill_scale=0.68),
    "example-spike": Scenario("consumption_spike", refill_scale=0.40, spike_zone="B", spike_scale=0.80),
    "example-gradual": Scenario(
        "gradual", refill_scale=0.40, leak_node="A4", leak_area_m2=0.00032, leak_ramp_steps=4,
        leak_basis="synthetic_stress",
    ),
    "example-sudden": Scenario("sudden", refill_scale=0.40, leak_node="C4", leak_area_m2=0.00250,
                               leak_basis="synthetic_stress"),
    "example-offline": Scenario(
        "sudden", refill_scale=0.40, leak_node="B4", leak_area_m2=0.00065,
        offline_sensor="P2", offline_start=3, offline_steps=6, leak_basis="synthetic_stress",
    ),
}


def terminal_targets(network):
    targets = {}
    for zone in network.zones:
        nodes = [node for node in network.branch_nodes(zone) if node in network.unmonitored]
        if nodes:
            targets[zone] = nodes[-1]
    if not targets:
        raise ValueError("Scenario generation requires at least one unmonitored junction")
    return targets


def use_reference_leak(case, profile):
    return replace(case, leak_area_m2=profile.area_m2, leak_basis="physical_reference",
                   leak_profile=profile.name, nominal_leak_lps=profile.nominal_lps)


def example_cases(network, profiles=None):
    cases = dict(EXAMPLES)
    terminals = tuple(terminal_targets(network).values())
    for index, run in enumerate(("example-gradual", "example-offline", "example-sudden")):
        if cases[run].leak_node not in network.unmonitored:
            cases[run] = replace(cases[run], leak_node=terminals[index % len(terminals)])
    if cases["example-spike"].spike_zone not in network.zones:
        cases["example-spike"] = replace(cases["example-spike"], spike_zone=network.zones[0])
    for index, (name, profile) in enumerate((profiles or {}).items()):
        kind = "sudden" if profile.severity == "major" else "gradual"
        cases[f"example-leak-{name}"] = use_reference_leak(Scenario(
            kind, refill_scale=0.4, leak_node=terminals[index % len(terminals)],
            leak_ramp_steps=1 if kind == "sudden" else 2,
        ), profile)
    return cases


def hidden_cases(network, rng, profiles=None):
    cases = [Scenario("normal", base_scale=rng.uniform(0.92, 1.10)) for _ in range(2)]
    cases.extend(
        Scenario("refill", base_scale=rng.uniform(0.94, 1.08), refill_scale=rng.uniform(0.36, 0.75),
                 refill_start=rng.randrange(2), refill_steps=rng.randint(3, 7))
        for _ in range(2)
    )
    cases.append(Scenario(
        "consumption_spike", refill_scale=rng.uniform(0.30, 0.50), spike_zone=rng.choice(network.zones),
        spike_start=rng.randint(3, 6), spike_steps=rng.randint(1, 3), spike_scale=rng.uniform(0.45, 1.0),
    ))

    severe_node = rng.choice(tuple(terminal_targets(network).values()))
    leak_nodes = []
    for zone in network.zones:
        locations = [node for node in network.unmonitored if network.graph.nodes[node]["zone"] == zone]
        keep = 1 if severe_node in locations else 2
        locations = [node for node in locations if node != severe_node]
        leak_nodes.extend(rng.sample(locations, k=min(keep, len(locations))))
    rng.shuffle(leak_nodes)
    leak_nodes = leak_nodes[:5]
    leak_nodes.extend(rng.choices(network.unmonitored, k=5 - len(leak_nodes)))
    leak_nodes.insert(3, severe_node)
    physical_names = ("minor_service", "minor_joint", "moderate", None, "major", "moderate")
    for index, node in enumerate(leak_nodes):
        gradual = index < 3
        offline = index == 5
        case = Scenario(
            "gradual" if gradual else "sudden",
            base_scale=rng.uniform(0.91, 1.11), refill_scale=rng.uniform(0.28, 0.62),
            refill_start=rng.randrange(2), refill_steps=rng.randint(4, 6),
            leak_node=node, leak_start=rng.randint(2, 6), leak_ramp_steps=rng.randint(3, 5) if gradual else 1,
            leak_area_m2=rng.uniform(0.0024, 0.0028) if node == severe_node else rng.uniform(0.00009, 0.00125),
            offline_sensor=rng.choice(PRESSURE_SENSORS) if offline else "",
            offline_start=rng.randint(1, 4) if offline else 0,
            offline_steps=rng.randint(4, 8) if offline else 0,
            leak_basis="synthetic_stress",
        )
        if profiles is not None and physical_names[index] is not None:
            case = use_reference_leak(case, profiles[physical_names[index]])
        cases.append(case)
    cases.append(Scenario(
        "refill", refill_scale=rng.uniform(0.44, 0.66), offline_sensor=rng.choice(PRESSURE_SENSORS),
        offline_start=rng.randint(1, 4), offline_steps=rng.randint(5, 9),
    ))
    rng.shuffle(cases)
    return {
        f"r{rng.getrandbits(64):016x}": replace(case, noise_seed=rng.getrandbits(64))
        for case in cases
    }
