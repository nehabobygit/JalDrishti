import math
import random
import unittest
from pathlib import Path

import networkx as nx
from shapely.geometry import Point, shape

from digital_twin.calibration import physical_leak_profiles
from digital_twin.citywide.__main__ import network_balance, zone_balance, zone_impacts
from digital_twin.citywide.events import blind_cases, examples
from digital_twin.citywide.geography import CACHE, read_json, tile_xy
from digital_twin.citywide.model import build_city, coverage, pipe_features, road_features, simulate_city
from digital_twin.citywide.replay import observations, project_zone, validate_observations
from digital_twin.datasets import validate_replay
from digital_twin.hydraulics import MASS_BALANCE_TOLERANCE_LPS, make_model
from digital_twin.references import load_references
from digital_twin.scenarios import NORMAL


class CitywideTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.refs = load_references()
        cls.city, cls.allocation, cls.demand = build_city(cls.refs)
        cls.profiles = physical_leak_profiles(cls.refs, 30)

    def test_geography_and_elevation_provenance(self):
        self.assertEqual(self.city.boundary["properties"]["osm_relation"], 7902476)
        boundary = shape(self.city.boundary["geometry"])
        self.assertTrue(boundary.is_valid)
        for node in self.city.junctions:
            data = self.city.graph.nodes[node]
            self.assertTrue(boundary.covers(Point(*data["at"])), node)
            self.assertGreater(data["osm_node"], 0)
            self.assertTrue(700 < data["elevation_m"] < 1100)
            self.assertLessEqual(data["target_snap_m"], self.city.config["maximum_snap_m"])
            self.assertIn(data["terrain_tile"], self.city.corridors["provenance"]["terrain_tiles_used"])
            x, y = map(math.floor, tile_xy(*data["at"], 11))
            self.assertEqual(data["terrain_tile"], f"11-{x}-{y}.png")
        self.assertEqual(len({feature["properties"]["zone"] for feature in pipe_features(self.city)["features"]}), 9)
        self.assertTrue(all(feature["properties"]["osm_way_ids"] for feature in road_features(self.city)["features"]))

    def test_connected_multiple_sources_and_sensors(self):
        graph = self.city.graph
        self.assertEqual(len(self.city.zones), 9)
        self.assertEqual(len(self.city.reservoir_ids), 9)
        self.assertEqual(len(self.city.junctions), 45)
        self.assertEqual(graph.number_of_edges(), 65)
        self.assertTrue(nx.is_weakly_connected(graph))
        self.assertEqual({node for source in self.city.reservoir_ids for node in nx.node_connected_component(
            graph.to_undirected(as_view=True), source)}, set(graph))
        self.assertEqual(len(self.city.sensors), 36)
        for zone in self.city.zones:
            channels = self.city.sensors_in(zone)
            self.assertEqual([self.city.sensors[sensor]["legacy_id"] for sensor in channels], ["Q0", "P1", "P2", "P3"])
            self.assertEqual(len(self.city.unmonitored_in(zone)), 2)
        flags = coverage(self.city)
        self.assertEqual(len(flags), 45)
        self.assertEqual(sum(row["pressure_meter_at_node"] for row in flags), 27)
        self.assertTrue(all(row["network_distance_to_zone_gauge_m"] >= 0 for row in flags))

    def test_local_demands_and_distributed_events(self):
        self.assertEqual(self.demand["assumed_neighbourhood_residents"], 10800)
        self.assertAlmostEqual(sum(row["domestic_lps"] for row in self.allocation) * 86400, 10800 * 65)
        self.assertAlmostEqual(sum(row["total_lps"] for row in self.allocation), self.demand["normal_total_lps"])
        events = examples(self.city, self.profiles)
        self.assertEqual(len(events), 38)
        cases = blind_cases(self.city, self.profiles, random.Random(42))
        self.assertEqual(len(cases), 12)
        self.assertGreaterEqual(len({scope for _, scope, _ in cases if scope != "citywide"}), 6)
        self.assertEqual(sum(bool(case.leak_node) for _, _, case in cases), 6)
        self.assertEqual(sum(bool(case.offline_sensor) for _, _, case in cases), 2)
        for _, zone, case in cases:
            if case.leak_node:
                self.assertIn(case.leak_node, self.city.unmonitored_in(zone))
            if case.offline_sensor:
                self.assertIn(case.offline_sensor, self.city.sensors_in(zone))

    def test_hydraulics_sensor_projection_and_loss(self):
        model = make_model(self.city, NORMAL, step=0)
        self.assertEqual(set(model.reservoir_name_list), set(self.city.reservoir_ids))
        self.assertEqual(set(model.junction_name_list), set(self.city.junctions))
        normal = simulate_city(self.city, NORMAL)
        snapshot = normal[0]
        self.assertGreaterEqual(min(snapshot.pressure_m.values()), 12)
        self.assertLessEqual(max(snapshot.pressure_m.values()), 85)
        self.assertLess(snapshot.balance_error_lps, MASS_BALANCE_TOLERANCE_LPS)
        self.assertLess(network_balance(self.city, snapshot), MASS_BALANCE_TOLERANCE_LPS)
        self.assertTrue(all(zone_balance(self.city, snapshot, zone) < MASS_BALANCE_TOLERANCE_LPS for zone in self.city.zones))
        cases = {name: case for name, _, case in examples(self.city, self.profiles)}
        leak = cases["city-W-sudden"]
        changed = simulate_city(self.city, leak)
        self.assertGreater(changed[4].leak_lps[leak.leak_node], 0)
        impacts = {row["zone"]: row for row in zone_impacts(self.city, "test", normal, changed, 28, leak)}
        self.assertGreater(impacts["W"]["physical_litres_30min"], 0)
        self.assertEqual(impacts["CTR"]["physical_litres_30min"], 0)
        offline = cases["city-W-offline"]
        rows = list(observations(self.city, "offline", normal, offline))
        validate_observations(rows, self.city.sensors.keys(), 1)
        projected = project_zone(rows, self.city.sensors, "W")
        validate_replay(projected, 1)
        self.assertIsNone(projected[4]["head_m"][1])
        self.assertEqual(projected[4]["flow_lps"], round(snapshot.pipe_flow_lps["BLR-W-FEED"], 6))


class PublishedBundleTests(unittest.TestCase):
    def test_checked_in_geography_cache(self):
        self.assertLess(sum(path.stat().st_size for path in Path(CACHE).iterdir()), 1_000_000)
        self.assertGreater(read_json(CACHE / "corridors.json")["provenance"]["road_nodes_in_selected_component"], 1000)
