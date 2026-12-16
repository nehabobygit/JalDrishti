"""Build the shared spatial graph from the map fixture and bundled terrain."""

import json
import math
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path

import networkx as nx
from PIL import Image


REPO = Path(__file__).resolve().parent.parent
SITE = Path(__file__).with_name("kengeri.json")
SOURCE = "R0"  # The original Kengeri handoff ID.
PRESSURE_SENSORS = ("P1", "P2", "P3")


@dataclass(frozen=True)
class Network:
    graph: nx.DiGraph
    sensors: dict
    site: dict
    asset_directory: Path

    @property
    def source_id(self):
        return self.sensors["Q0"]["node_id"]

    @property
    def reservoir_ids(self):
        return (self.source_id,)

    @property
    def inlet_pipe_ids(self):
        return self.sensors["Q0"]["pipe_ids"]

    @property
    def zones(self):
        return tuple(self.site["paths"])

    def branch_nodes(self, zone):
        return [node for node in self.junctions if self.graph.nodes[node]["zone"] == zone]

    @property
    def junctions(self):
        return tuple(node for node in self.graph if node != self.source_id)

    @property
    def unmonitored(self):
        monitored = {self.sensors[sensor]["node_id"] for sensor in PRESSURE_SENSORS}
        return tuple(node for node in self.junctions if node not in monitored)


def distance_m(start, end):
    lon1, lat1 = map(math.radians, start)
    lon2, lat2 = map(math.radians, end)
    haversine = math.sin((lat2 - lat1) / 2) ** 2
    haversine += math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6_371_008.8 * math.asin(math.sqrt(haversine))


def terrain_elevation_m(image, coordinates, xyz):
    tile_x, tile_y, zoom = xyz
    lon, lat = coordinates
    x = (lon + 180) / 360 * 2**zoom - tile_x
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * 2**zoom - tile_y
    if not (0 <= x < 1 and 0 <= y < 1):
        raise ValueError(f"Point {coordinates} is outside the bundled terrain tile")
    red, green, blue = image.getpixel((int(x * image.width), int(y * image.height)))
    return round(red * 256 + green + blue / 256 - 32768)


def build_network(site_path=SITE):
    site_path = Path(site_path).resolve()
    site = json.loads(site_path.read_text(encoding="utf-8"))
    assets = (site_path.parent / site.get("asset_directory", ".")).resolve()
    hydraulic = site["hydraulics"]
    source_id = hydraulic["source_id"]
    gauges = hydraulic["pressure_sensors"]
    if set(gauges) != set(PRESSURE_SENSORS) or len(set(gauges.values())) != len(PRESSURE_SENSORS):
        raise ValueError("Configure P1, P2 and P3 at distinct junctions")
    if not site["paths"] or any(not path for path in site["paths"].values()):
        raise ValueError("Each configured zone needs a nonempty radial path")
    terrain = None
    if "terrain" in site:
        with Image.open(assets / site["terrain"]["file"]) as image:
            terrain = image.convert("RGB")

    def elevation(node, coordinates):
        given = site.get("elevations_m", {})
        if node in given:
            value = given[node]
            if not math.isfinite(value):
                raise ValueError(f"Invalid elevation at {node}")
            return value
        if terrain is None:
            raise ValueError(f"Supply an elevation or terrain coverage for {node}")
        return terrain_elevation_m(terrain, coordinates, site["terrain"]["xyz"])

    def in_range(value, lower, upper):
        return math.isfinite(value) and lower <= value <= upper

    points = [site["inlet"], *(at for path in site["paths"].values() for at in path)]
    if any(not in_range(lon, -180, 180) or not in_range(lat, -90, 90) for lon, lat in points):
        raise ValueError("Coordinates must be valid WGS84 longitude and latitude")
    if not math.isfinite(hydraulic["source_head_above_ground_m"]) or hydraulic["source_head_above_ground_m"] <= 0:
        raise ValueError("Supply head above ground must be positive")

    graph = nx.DiGraph()
    inlet_elevation = elevation(source_id, site["inlet"])
    graph.add_node(source_id, kind="reservoir", zone="", at=site["inlet"], elevation_m=inlet_elevation,
                   source_head_m=inlet_elevation + hydraulic["source_head_above_ground_m"], base_demand_lps=0.0)
    for zone, path in site["paths"].items():
        previous = source_id
        diameters = hydraulic["pipe_diameters_m"]
        demands = hydraulic["legacy_demands_lps"]
        diameters = diameters[zone] if isinstance(diameters, dict) else diameters
        demands = demands[zone] if isinstance(demands, dict) else demands
        for index, (at, diameter, demand) in enumerate(zip(path, diameters, demands, strict=True), start=1):
            junction = f"{zone}{index}"
            if junction in graph or not in_range(diameter, 0.0001, math.inf) or not in_range(demand, 0, math.inf):
                raise ValueError(f"Duplicate junction or invalid hydraulic properties for {junction}")
            graph.add_node(junction, kind="junction", zone=zone, at=at, elevation_m=elevation(junction, at),
                           base_demand_lps=demand)
            graph.add_edge(previous, junction, pipe_id=f"{zone}-{index}", zone=zone,
                           length_m=distance_m(graph.nodes[previous]["at"], at), diameter_m=diameter,
                           roughness_hw=hydraulic["roughness_hw"])
            previous = junction

    sensors = {
        "Q0": {"node_id": source_id, "quantity": "inlet_flow", "unit": "L/s",
               "pipe_ids": [graph.edges[edge]["pipe_id"] for edge in graph.out_edges(source_id)]},
    }
    for sensor in PRESSURE_SENSORS:
        node = gauges[sensor]
        if node not in graph or node == source_id:
            raise ValueError(f"{sensor} must reference a configured junction")
        sensors[sensor] = {"node_id": node, "quantity": "pressure_head", "unit": "m", "pipe_ids": []}

    if not nx.is_arborescence(graph) or any(edge["length_m"] <= 0 for _, _, edge in graph.edges(data=True)):
        raise ValueError("Each pipe needs distinct endpoints and each junction must connect to the source")
    if not in_range(hydraulic["roughness_hw"], 1, math.inf):
        raise ValueError("Hazen–Williams roughness must be positive")
    return Network(graph, sensors, site, assets)


def geography_manifest(network):
    local_tiles = [network.asset_directory / f"{x}-{y}.pbf"
                   for x, y in network.site.get("vector_tiles", {}).get("tiles_xy", [])]
    if "terrain" in network.site:
        local_tiles.append(network.asset_directory / network.site["terrain"]["file"])
    return {
        key: network.site[key]
        for key in ("site_id", "area", "coordinates", "center", "map_bounds", "vector_tiles", "terrain", "map_fixture")
        if key in network.site
    } | {
        "bundled_sources": [
            {"path": tile.relative_to(REPO).as_posix() if tile.is_relative_to(REPO) else tile.name,
             "sha256": sha256(tile.read_bytes()).hexdigest()}
            for tile in local_tiles
        ],
        "hydraulic_asset_provenance": "Simulated hydraulic assets. Elevations use site inputs or approximate terrain.",
    }


def feature_collection(features):
    return {"type": "FeatureCollection", "features": features}


def feature(geometry_type, coordinates, **properties):
    return {
        "type": "Feature", "geometry": {"type": geometry_type, "coordinates": coordinates},
        "properties": properties,
    }


def landmarks_geojson(network):
    return feature_collection([
        feature("Point", [lon, lat], name=name, source=network.site.get("landmark_source", "Site configuration"))
        for name, lon, lat in network.site.get("landmarks", [])
    ])


def network_geojson(network):
    graph = network.graph
    features = []
    for zone in network.zones:
        nodes = network.branch_nodes(zone)
        pipe_ids = [graph.edges[edge]["pipe_id"] for edge in zip([network.source_id, *nodes[:-1]], nodes, strict=True)]
        features.append(feature(
            "LineString", [graph.nodes[node]["at"] for node in [network.source_id, *nodes]],
            zone=zone, pipe_ids=pipe_ids, simulated=True,
        ))
        features.extend(
            feature("Point", graph.nodes[node]["at"], zone=zone, node_id=node, simulated=True)
            for node in nodes
        )
    return feature_collection(features)
