"""Convert the cached road reference into a synthetic, multi-source hydraulic graph."""

from dataclasses import dataclass
from math import isfinite

import networkx as nx

from ..calibration import allocate_demand
from ..hydraulics import simulate
from ..network import feature, feature_collection
from .geography import CACHE, CONFIG, OSM_ATTRIBUTION, read_json


@dataclass(frozen=True)
class CityNetwork:
    graph: nx.DiGraph
    sensors: dict
    site: dict
    config: dict
    boundary: dict
    corridors: dict

    @property
    def reservoir_ids(self):
        return tuple(node for node, data in self.graph.nodes(data=True) if data["kind"] == "reservoir")

    @property
    def inlet_pipe_ids(self):
        return tuple(spec["pipe_id"] for spec in self.sensors.values() if spec["kind"] == "flow")

    @property
    def junctions(self):
        return tuple(node for node, data in self.graph.nodes(data=True) if data["kind"] == "junction")

    @property
    def zones(self):
        return tuple(self.config["zones"])

    def junctions_in(self, zone):
        return tuple(node for node in self.junctions if self.graph.nodes[node]["zone"] == zone)

    def sensors_in(self, zone):
        return tuple(sensor for sensor, spec in self.sensors.items() if spec["zone"] == zone)

    def unmonitored_in(self, zone):
        gauged = {self.sensors[sensor]["node_id"] for sensor in self.sensors_in(zone)
                  if self.sensors[sensor]["kind"] == "pressure"}
        return tuple(node for node in self.junctions_in(zone) if node not in gauged)


def build_city(references, cache=CACHE, config_path=CONFIG):
    config = read_json(config_path)
    boundary = read_json(cache / "boundary.geojson")
    corridors = read_json(cache / "corridors.json")
    if boundary["properties"]["osm_relation"] != config["boundary_relation"]:
        raise ValueError("Cached boundary does not match the configured OSM relation")
    graph = nx.DiGraph()
    for node, geographic in corridors["junctions"].items():
        if not isfinite(geographic["elevation_m"]) or geographic["zone"] not in config["zones"]:
            raise ValueError(f"Invalid cached junction {node}")
        graph.add_node(node, kind="junction", **geographic)

    diameters = {"local": config["local_pipe_diameter_m"], "local_loop": config["local_loop_diameter_m"],
                 "interzone": config["interzone_link_diameter_m"]}
    if any(not isfinite(value) or value <= 0 for value in (*diameters.values(), config["roughness_hw"])):
        raise ValueError("Pipe diameters and roughness must be positive")
    for index, route in enumerate(corridors["routes"], start=1):
        start, end = route["from"], route["to"]
        if (start not in graph or end not in graph or graph.has_edge(start, end) or graph.has_edge(end, start)
                or not isfinite(route["length_m"]) or route["length_m"] <= 0 or start == end):
            raise ValueError(f"Invalid cached corridor {start} to {end}")
        graph.add_edge(start, end, pipe_id=f"BLR-P{index:03}", length_m=route["length_m"],
                       diameter_m=diameters[route["kind"]], roughness_hw=config["roughness_hw"],
                       kind=route["kind"], coordinates=route["coordinates"], osm_ways=route["osm_ways"])

    sensors = {}
    for zone in config["zones"]:
        junctions = [f"BLR-{zone}-J{i}" for i in range(5)]
        if any(node not in graph or graph.nodes[node]["zone"] != zone for node in junctions):
            raise ValueError(f"Missing required cached junctions in {zone}")
        hub = junctions[0]
        reservoir = f"BLR-{zone}-R"
        feed = f"BLR-{zone}-FEED"
        peak = max(graph.nodes[node]["elevation_m"] for node in junctions)
        graph.add_node(reservoir, kind="reservoir", zone=zone, at=graph.nodes[hub]["at"],
                       elevation_m=graph.nodes[hub]["elevation_m"], base_demand_lps=0,
                       source_head_m=peak + config["reservoir_head_above_highest_zone_ground_m"])
        graph.add_edge(reservoir, hub, pipe_id=feed, kind="feed", check_valve=True,
                       length_m=config["reservoir_feed_length_m"], diameter_m=config["reservoir_feed_diameter_m"],
                       roughness_hw=config["roughness_hw"], osm_ways=[])
        sensors[f"BLR-{zone}-Q0"] = {"node_id": reservoir, "pipe_id": feed, "legacy_id": "Q0", "zone": zone,
                                       "kind": "flow", "unit": "L/s", "at": graph.nodes[reservoir]["at"]}
        for index, junction in enumerate((junctions[0], junctions[1], junctions[3]), start=1):
            channel = f"P{index}"
            sensors[f"BLR-{zone}-{channel}"] = {"node_id": junction, "pipe_id": "", "legacy_id": channel, "zone": zone,
                                                "kind": "pressure", "unit": "m", "at": graph.nodes[junction]["at"]}

    if not nx.is_weakly_connected(graph) or any(graph.in_degree(source) or graph.out_degree(source) != 1
                                             for source in (f"BLR-{zone}-R" for zone in config["zones"])):
        raise ValueError("Every supply zone must connect to the city graph and have one reservoir feed")
    site = {"area": "Bengaluru", "demand_profile": {
        "assumed_residents": config["assumed_residents_per_zone"] * len(config["zones"]),
        "non_domestic_weights": {f"BLR-{zone}-J{i}": weight for zone in config["zones"]
                                 for i, weight in ((0, 3), (1, 2), (3, 1))},
        "industrial_weights": {f"BLR-{zone}-J{i}": weight for zone in config["zones"] for i, weight in ((2, 2), (4, 1))},
    }}
    network = CityNetwork(graph, sensors, site, config, boundary, corridors)
    allocations, demand = allocate_demand(network, references)
    return network, allocations, demand


def pipe_features(network):
    return feature_collection([
        feature("LineString", data["coordinates"], pipe_id=data["pipe_id"], kind=data["kind"], from_node=start,
                to_node=end, zone=network.graph.nodes[start]["zone"], simulated=True)
        for start, end, data in network.graph.edges(data=True) if "coordinates" in data
    ] + [
        feature("Point", data["at"], node_id=node, kind=data["kind"], zone=data["zone"], simulated=True)
        for node, data in network.graph.nodes(data=True)
    ])


def road_features(network):
    return feature_collection([
        feature("LineString", route["coordinates"], osm_way_ids=route["osm_ways"], attribution=OSM_ATTRIBUTION,
                reference_only=True)
        for route in network.corridors["routes"]
    ])


def coverage(network, distance_threshold_m=1800):
    graph = network.graph.to_undirected(as_view=True).subgraph(network.junctions)
    rows = []
    for zone in network.zones:
        gauges = [network.sensors[sensor]["node_id"] for sensor in network.sensors_in(zone)
                  if network.sensors[sensor]["kind"] == "pressure"]
        distances = nx.multi_source_dijkstra_path_length(graph, gauges, weight="length_m")
        for node in network.junctions_in(zone):
            rows.append({"zone": zone, "node_id": node, "pressure_meter_at_node": node in gauges,
                         "network_distance_to_zone_gauge_m": round(distances[node], 2),
                         "distance_flag": distances[node] > distance_threshold_m})
    return rows


def simulate_city(network, case, state_cache=None):
    """Let Newton move away from the zero-pressure initial state before line search."""
    try:
        return simulate(network, case, state_cache=state_cache, solver_options={
            "MAXITER": 250, "TOL": 1e-8, "BT_START_ITER": 2,
        })
    except RuntimeError as error:
        raise RuntimeError(f"Citywide WNTR solve failed for {case.kind}") from error
