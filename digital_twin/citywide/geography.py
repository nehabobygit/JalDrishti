"""Build a compact offline geography cache from OSM and Terrarium terrain."""

import argparse
import json
from datetime import datetime, timezone
from hashlib import sha256
from itertools import combinations
from math import asinh, cos, floor, pi, radians, tan
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from PIL import Image


HERE = Path(__file__).resolve().parent
CONFIG = HERE / "zones.json"
CACHE = HERE / "cache"
TERRARIUM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium"
NOMINATIM = "https://nominatim.openstreetmap.org/lookup"
OVERPASS = "https://maps.vk.com/osm/tools/overpass/api/interpreter"
OSM_ATTRIBUTION = "© OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)"
USER_AGENT = "JalDrishti-Geography/1.0 (+https://github.com/nehabobygit/JalDrishti)"
ROAD_CLASSES = "trunk|primary|secondary|tertiary|trunk_link|primary_link|secondary_link|tertiary_link"


def file_digest(path):
    return sha256(path.read_bytes()).hexdigest()


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def save_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n",
                    encoding="utf-8")


def get_file(url, path):
    """Reuse raw inputs and publish each completed download atomically."""
    if not path.is_file():
        path.parent.mkdir(parents=True, exist_ok=True)
        with urlopen(Request(url, headers={"User-Agent": USER_AGENT}), timeout=120) as response:
            payload = response.read()
        if path.suffix == ".osm" and (b"<!DOCTYPE html" in payload[:500] or b"<way " not in payload):
            raise ValueError("Overpass did not return an OSM extract with roads")
        partial = path.with_suffix(".tmp")
        partial.write_bytes(payload)
        partial.replace(path)
    return path


def boundary_url(relation):
    return NOMINATIM + "?" + urlencode({"osm_ids": f"R{relation}", "format": "jsonv2", "polygon_geojson": 1})


def osm_boundary(path, relation):
    rows = read_json(path)
    if len(rows) != 1 or rows[0]["osm_type"] != "relation" or rows[0]["osm_id"] != relation:
        raise ValueError(f"Expected exactly the OSM boundary relation {relation}")
    place = rows[0]
    return {"type": "Feature", "geometry": place["geojson"],
            "properties": {"name": place["name"], "osm_relation": relation, "attribution": OSM_ATTRIBUTION,
                           "source_url": boundary_url(relation)}}


def tile_xy(lon, lat, zoom):
    return ((lon + 180) / 360 * 2**zoom, (1 - asinh(tan(radians(lat))) / pi) / 2 * 2**zoom)


def dem_tile(x, y, zoom, directory):
    return directory / f"{zoom}-{x}-{y}.png"


def fetch(config, raw, overpass):
    from shapely.geometry import shape

    boundary = get_file(boundary_url(config["boundary_relation"]), raw / "boundary.json")
    west, south, east, north = shape(osm_boundary(boundary, config["boundary_relation"])["geometry"]).bounds
    query = (f'[out:xml][timeout:70];way["highway"~"^({ROAD_CLASSES})$"]'
             f'({south - .004:.6f},{west - .004:.6f},{north + .004:.6f},{east + .004:.6f});(._;>;);out body;')
    roads = raw / "roads.osm"
    if not roads.is_file():
        get_file(overpass + "?" + urlencode({"data": query}), roads)
        (raw / "roads-source.txt").write_text(overpass, encoding="utf-8")
    zoom = config["elevation_zoom"]
    x_min, y_max = map(floor, tile_xy(west, south, zoom))
    x_max, y_min = map(floor, tile_xy(east, north, zoom))
    for x in range(x_min, x_max + 1):
        for y in range(y_min, y_max + 1):
            get_file(f"{TERRARIUM}/{zoom}/{x}/{y}.png", dem_tile(x, y, zoom, raw / "dem"))


def sample_terrain(at, zoom, directory, images):
    xx, yy = tile_xy(*at, zoom)
    x, y = floor(xx), floor(yy)
    path = dem_tile(x, y, zoom, directory)
    if path not in images:
        with Image.open(path) as image:
            images[path] = image.convert("RGB")
    image = images[path]
    r, g, b = image.getpixel((int((xx - x) * image.width), int((yy - y) * image.height)))
    return round(r * 256 + g + b / 256 - 32768), path.name


def prepare(raw, cache, config, road_source):
    import networkx as nx
    import numpy as np
    import osmnx as ox
    from pyproj import Transformer
    from scipy.spatial import cKDTree
    from shapely import intersects_xy, transform
    from shapely.geometry import LineString, shape
    from xml.etree.ElementTree import iterparse

    boundary_path = raw / "boundary.json"
    road_path = raw / "roads.osm"
    boundary = osm_boundary(boundary_path, config["boundary_relation"])
    geometry = shape(boundary["geometry"])
    if geometry.geom_type not in {"Polygon", "MultiPolygon"} or not geometry.is_valid:
        raise ValueError("OSM city boundary must be a valid polygon")
    project = Transformer.from_crs(4326, 32643, always_xy=True).transform
    unproject = Transformer.from_crs(32643, 4326, always_xy=True).transform
    raw_graph = ox.graph_from_xml(road_path, bidirectional=True, simplify=False, retain_all=True)
    ids = list(raw_graph)
    x = [raw_graph.nodes[node]["x"] for node in ids]
    y = [raw_graph.nodes[node]["y"] for node in ids]
    inside = {node for node, keep in zip(ids, intersects_xy(geometry, x, y), strict=True) if keep}
    roads = nx.Graph()
    for a, b, edge in raw_graph.edges(data=True):
        if a in inside and b in inside and a != b and edge["length"] > 0:
            if not roads.has_edge(a, b) or edge["length"] < roads.edges[a, b]["length"]:
                roads.add_edge(a, b, length=edge["length"], osmid=int(edge["osmid"]))
    roads = roads.subgraph(max(nx.connected_components(roads), key=len)).copy()
    if not roads:
        raise ValueError("No connected OSM roads inside the city boundary")
    def at(node):
        return [raw_graph.nodes[node]["x"], raw_graph.nodes[node]["y"]]

    road_ids = list(roads)
    projected = np.array([project(*at(node)) for node in road_ids])
    search = cKDTree(projected)
    reserved = set()

    def snap(point, minimum_separation=0):
        ix = search.query_ball_point(point, r=config["maximum_snap_m"])
        for index in sorted(ix, key=lambda i: (np.linalg.norm(projected[i] - point), road_ids[i])):
            node = road_ids[index]
            if node not in reserved and all(np.linalg.norm(projected[index] - project(*at(other))) >= minimum_separation
                                            for other in reserved):
                reserved.add(node)
                return node, round(float(np.linalg.norm(projected[index] - point)), 2)
        raise ValueError(f"No unique in-boundary OSM road node close to target {unproject(*point)}")

    images = {}
    junctions = {}
    hubs = {}
    routes = []
    chosen = {}
    for zone, detail in config["zones"].items():
        center = np.array(project(*detail["anchor"]))
        offset = config["satellite_offset_km"] * 1000
        sites = (center, center + (0, offset), center + (offset, 0), center + (0, -offset), center + (-offset, 0))
        for index, point in enumerate(sites):
            road_node, error = snap(point, minimum_separation=600)
            node = f"BLR-{zone}-J{index}"
            chosen[node] = road_node
            ground, terrain = sample_terrain(at(road_node), config["elevation_zoom"], raw / "dem", images)
            junctions[node] = {"zone": zone, "at": at(road_node), "osm_node": road_node, "elevation_m": ground,
                               "terrain_tile": terrain, "target_snap_m": error}
        hubs[zone] = f"BLR-{zone}-J0"

    def route(start, end, kind):
        path = nx.shortest_path(roads, chosen[start], chosen[end], weight="length", method="dijkstra")
        edges = [roads.edges[a, b] for a, b in zip(path, path[1:])]
        line = transform(LineString([at(node) for node in path]), lambda xy: np.column_stack(project(*xy.T))).simplify(10)
        line = transform(line, lambda xy: np.column_stack(unproject(*xy.T)))
        return {"from": start, "to": end, "kind": kind, "length_m": round(sum(edge["length"] for edge in edges), 2),
                "osm_ways": list(dict.fromkeys(edge["osmid"] for edge in edges)),
                "coordinates": [[round(lon, 7), round(lat, 7)] for lon, lat in line.coords]}

    for zone, hub in hubs.items():
        terminals = [f"BLR-{zone}-J{i}" for i in range(1, 5)]
        routes.extend(route(hub, end, "local") for end in terminals)
        routes.append(route(terminals[0], terminals[1], "local_loop"))

    transfers = nx.Graph()
    for left, right in combinations(hubs.values(), 2):
        transfers.add_edge(left, right, weight=float(np.linalg.norm(
            np.array(project(*junctions[left]["at"])) - project(*junctions[right]["at"]))))
    links = nx.minimum_spanning_tree(transfers)
    remaining = sorted((data["weight"], left, right) for left, right, data in transfers.edges(data=True)
                       if not links.has_edge(left, right))
    for _, left, right in remaining[:3]:
        links.add_edge(left, right)
    routes.extend(route(left, right, "interzone") for left, right in links.edges)

    osm_base = None
    for _, item in iterparse(road_path, events=("start",)):
        if item.tag == "meta":
            osm_base = item.get("osm_base")
        if item.tag in {"node", "way"}:
            break
    provenance = {"prepared_at_utc": datetime.now(timezone.utc).isoformat(), "attribution": OSM_ATTRIBUTION,
                  "boundary_sha256": file_digest(boundary_path), "road_extract_sha256": file_digest(road_path),
                  "road_source": road_source, "road_osm_base_utc": osm_base, "road_filters": ROAD_CLASSES.split("|"),
                  "osmnx_version": ox.__version__, "road_nodes_in_selected_component": roads.number_of_nodes(),
                  "road_edges_in_selected_component": roads.number_of_edges(), "boundary_area_km2":
                  round(transform(geometry, lambda xy: np.column_stack(project(*xy.T))).area / 1_000_000, 2),
                  "bounds_lon_lat": list(geometry.bounds),
                  "terrain_source": TERRARIUM, "terrain_method": "z11 Terrarium nearest pixel, metres rounded",
                  "terrain_tiles_used": {path.name: file_digest(path) for path in sorted(images)},
                  "route_geometry": "OSMnx road graph shortest paths, displayed with 10 m simplification. Hydraulic "
                                    "lengths use unsimplified OSM distances. Overlapping corridors may represent separate pipes."}
    cache.mkdir(parents=True, exist_ok=True)
    save_json(cache / "boundary.geojson", boundary)
    save_json(cache / "corridors.json", {"provenance": provenance, "junctions": junctions, "routes": routes})
    print(f"Cached {len(junctions)} sampled junctions and {len(routes)} mapped road corridors in {cache}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw-dir", required=True, type=Path)
    parser.add_argument("--cache-dir", default=CACHE, type=Path)
    parser.add_argument("--overpass", default=OVERPASS)
    parser.add_argument("--download", action="store_true", help="Fetch missing input files before preparing cache")
    args = parser.parse_args()
    config = read_json(CONFIG)
    if args.download:
        fetch(config, args.raw_dir, args.overpass)
    recorded_source = args.raw_dir / "roads-source.txt"
    source = recorded_source.read_text(encoding="utf-8-sig").strip() if recorded_source.exists() else args.overpass
    prepare(args.raw_dir, args.cache_dir, config, source)


if __name__ == "__main__":
    main()
