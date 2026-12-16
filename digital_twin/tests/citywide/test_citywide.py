import csv
import math
import random
import unittest
from collections import defaultdict
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, call, patch

import networkx as nx
from shapely.geometry import Point, shape

from digital_twin.calibration import physical_leak_profiles
from digital_twin.citywide.__main__ import network_balance, write_signatures, zone_balance, zone_impacts
from digital_twin.citywide.events import blind_cases, examples
from digital_twin.citywide.geography import CACHE, read_json, tile_xy
from digital_twin.citywide.model import build_city, coverage, pipe_features, road_features, simulate_city
from digital_twin.citywide.replay import observations, project_zone, validate_observations
from digital_twin.datasets import DEFAULT_OUTPUT, model_heads, validate_replay, write_table
from digital_twin.hydraulics import MASS_BALANCE_TOLERANCE_LPS, SERVICE_PRESSURE_M, Snapshot, make_model
from digital_twin.impact import calculate_impact
from digital_twin.references import load_references
from digital_twin.scenarios import NORMAL, SCORING_STEPS, STEPS


PUBLISHED_BUNDLE = DEFAULT_OUTPUT / "citywide-200ccc4e9834"


def read_node_heads(path, has_candidates=False):
    groups = defaultdict(lambda: defaultdict(dict))
    fields = ["step", "node_id", "pressure_head_m"]
    if has_candidates:
        fields.insert(0, "candidate_id")
    with path.open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        if reader.fieldnames != fields:
            raise ValueError(f"Unexpected head table schema in {path.name}")
        for row in reader:
            values = groups[row.get("candidate_id")][int(row["step"])]
            node = row["node_id"]
            value = float(row["pressure_head_m"])
            if node in values or not math.isfinite(value):
                raise ValueError(f"Duplicate or invalid head row in {path.name}")
            values[node] = value
    return groups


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

    def test_public_head_export_keeps_candidate_identity_and_counts_distinct_crossings(self):
        network = SimpleNamespace(zones=("Z",), sensors={"P": {"kind": "pressure", "node_id": "A"}},
                                  unmonitored_in=lambda _: ("B",), sensors_in=lambda _: ("P",))
        base = Snapshot(1.0, {"A": 12.0, "B": 15.0, "C": 11.0}, {}, {}, {})
        changed = replace(base, pressure_m={"A": 11.75, "B": 12.0, "C": 10.9}, leak_lps={"B": .15})
        baseline = [base] * len(STEPS)
        solve = Mock(return_value=[changed] * len(STEPS))
        with TemporaryDirectory() as temporary:
            directory = Path(temporary)
            write_table(directory / "healthy_node_heads.csv", model_heads(baseline))
            write_signatures(directory, network, {"major": self.profiles["major"]}, baseline, solve)
            healthy = read_node_heads(directory / "healthy_node_heads.csv")[None]
            candidates = read_node_heads(directory / "candidate_node_heads.csv", has_candidates=True)
        solve.assert_called_once()
        self.assertEqual(set(candidates), {"B-major"})
        self.assertEqual(candidates["B-major"][4], changed.pressure_m)
        impact = calculate_impact({}, {}, healthy, candidates["B-major"], (4, 4, 5))
        self.assertEqual(impact.affected_nodes, ("A",))
        self.assertEqual(impact.valid_service_intervals, 2)

    def test_replay_uses_assumed_zero_mean_gaussian_noise_by_sensor_kind(self):
        sensors = {"Q": {"kind": "flow", "pipe_id": "feed"}, "P": {"kind": "pressure", "node_id": "A"}}
        snapshot = Snapshot(1.0, {"A": 20.0}, {"feed": 1.0}, {}, {})
        with patch("digital_twin.citywide.replay.random.Random") as random_factory:
            gaussian = random_factory.return_value.gauss
            gaussian.side_effect = [0.06, 0.08]
            row, = observations(SimpleNamespace(sensors=sensors), "noise-test", [snapshot], replace(NORMAL, noise_seed=1))
        self.assertEqual(gaussian.call_args_list, [call(0, 0.06), call(0, 0.08)])
        self.assertEqual(row["sensors"], {"Q": 1.06, "P": 20.08})


class PublishedBundleTests(unittest.TestCase):
    def test_checked_in_geography_cache(self):
        self.assertLess(sum(path.stat().st_size for path in Path(CACHE).iterdir()), 1_000_000)
        self.assertGreater(read_json(CACHE / "corridors.json")["provenance"]["road_nodes_in_selected_component"], 1000)

    def test_analytics_tables_cover_every_public_case_step_and_junction(self):
        bundle = PUBLISHED_BUNDLE
        manifest = read_json(bundle / "manifest.json")
        self.assertTrue({"healthy_node_heads.csv", "candidate_node_heads.csv"} <= set(manifest["files"]))
        # The archived bundle can be backfilled using an independent EPANET solve.
        # Its comparison allows the measured cross-solver difference, separate from sensor noise.
        comparison_tolerance = {"WNTR": 2e-6, "EPANET 2.2": 1e-4}[manifest["node_head_export_engine"]]
        with (bundle / "nodes.csv").open(encoding="utf-8", newline="") as stream:
            nodes = {row["node_id"] for row in csv.DictReader(stream) if row["kind"] == "junction"}
        self.assertEqual(len(nodes), 45)
        healthy = read_node_heads(bundle / "healthy_node_heads.csv")[None]
        candidates = read_node_heads(bundle / "candidate_node_heads.csv", has_candidates=True)
        self.assertEqual(len(candidates), 72)
        for by_step in (healthy, *candidates.values()):
            self.assertEqual(set(by_step), set(STEPS))
            self.assertTrue(all(set(heads) == nodes for heads in by_step.values()))

        gauges = {sensor: spec["node_id"] for sensor, spec in manifest["sensors"].items() if spec["kind"] == "pressure"}
        for row in read_json(bundle / "healthy_baseline.json"):
            for gauge, node in gauges.items():
                self.assertAlmostEqual(row["sensors"][gauge], healthy[row["step"]][node], delta=comparison_tolerance)
        with (bundle / "pressure_signatures.csv").open(encoding="utf-8", newline="") as stream:
            signatures = list(csv.DictReader(stream))
        self.assertEqual(len(signatures), 936)
        self.assertEqual({(row["candidate_id"], int(row["step"])) for row in signatures},
                         {(case, step) for case in candidates for step in STEPS})
        for row in signatures:
            step = int(row["step"])
            fitted = candidates[row["candidate_id"]][step]
            for gauge, node in gauges.items():
                self.assertAlmostEqual(healthy[step][node] - fitted[node], float(row[gauge]), delta=comparison_tolerance)

        for case, by_step in candidates.items():
            independently_crossed = {node for node in nodes for step in SCORING_STEPS
                                     if healthy[step][node] >= SERVICE_PRESSURE_M > by_step[step][node]}
            impact = calculate_impact({}, {}, healthy, by_step, SCORING_STEPS)
            self.assertEqual(impact.valid_service_intervals, len(SCORING_STEPS), case)
            self.assertEqual(set(impact.affected_nodes), independently_crossed, case)
            self.assertFalse(independently_crossed, case)
