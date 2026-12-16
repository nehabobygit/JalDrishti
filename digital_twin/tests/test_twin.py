import csv
import json
import random
import tempfile
import unittest
from collections import Counter
from math import sqrt
from pathlib import Path
from unittest.mock import patch

from digital_twin.datasets import EXPECTED_BLIND_GROUPS, generate, readings, validate_directories, validate_replay
from digital_twin.hydraulics import DISCHARGE_COEFFICIENT, MASS_BALANCE_TOLERANCE_LPS, SERVICE_PRESSURE_M, simulate
from digital_twin.impact import calculate_impact
from digital_twin.network import REPO, build_network
from digital_twin.scenarios import EXAMPLES, HEALTHY, SCORING_STEPS, STEPS, hidden_cases


def read_csv(path):
    with path.open(encoding="utf-8", newline="") as stream:
        return list(csv.DictReader(stream))


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


class HydraulicTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.network = build_network()
        cls.healthy = simulate(cls.network, HEALTHY)

    def test_healthy_pressure_and_refill_response(self):
        self.assertGreater(self.healthy[0].flow_lps, self.healthy[8].flow_lps)
        self.assertLess(self.healthy[0].pressure_m["A3"], self.healthy[8].pressure_m["A3"])
        for snap in self.healthy:
            self.assertGreaterEqual(min(snap.pressure_m.values()), SERVICE_PRESSURE_M)
            self.assertLess(snap.balance_error_lps, MASS_BALANCE_TOLERANCE_LPS)

    def test_gradual_leak_changes_flow_and_pressure_after_onset(self):
        case = EXAMPLES["example-gradual"]
        result = simulate(self.network, case)
        before, at, later = result[case.leak_start - 1:case.leak_start + 2]
        self.assertEqual(before.leak_lps[case.leak_node], 0)
        self.assertGreater(at.leak_lps[case.leak_node], 0)
        self.assertGreater(later.leak_lps[case.leak_node], at.leak_lps[case.leak_node])
        self.assertGreater(at.flow_lps, self.healthy[case.leak_start].flow_lps)
        self.assertLess(at.pressure_m["A3"], self.healthy[case.leak_start].pressure_m["A3"])

    def test_spike_and_sudden_leak_are_different_hydraulic_inputs(self):
        spike = EXAMPLES["example-spike"]
        spike_results = simulate(self.network, spike)
        self.assertGreater(spike_results[spike.spike_start].flow_lps, self.healthy[spike.spike_start].flow_lps)
        self.assertEqual(sum(snap.leak_lps["B4"] for snap in spike_results), 0)
        sudden = EXAMPLES["example-sudden"]
        result = simulate(self.network, sudden)
        self.assertEqual(result[sudden.leak_start - 1].leak_lps["C4"], 0)
        active = result[sudden.leak_start]
        self.assertGreater(active.leak_lps["C4"], 0)
        self.assertLess(active.pressure_m["C4"], SERVICE_PRESSURE_M)
        expected = 1000 * DISCHARGE_COEFFICIENT * sudden.leak_area_m2 * sqrt(2 * 9.80665 * active.pressure_m["C4"])
        self.assertAlmostEqual(active.leak_lps["C4"], expected, delta=0.001 * expected)

    def test_outage_changes_only_observed_channel(self):
        case = EXAMPLES["example-offline"]
        snapshots = simulate(self.network, case)
        rows = readings(self.network, "example-offline", snapshots, case)
        validate_replay(rows, 1)
        self.assertEqual([row["step"] for row in rows if row["head_m"][1] is None], list(range(3, 9)))
        self.assertTrue(all(row["head_m"][0] is not None and row["head_m"][2] is not None for row in rows))
        self.assertTrue(all(snap.pressure_m["B3"] > 0 for snap in snapshots))


class ImpactTests(unittest.TestCase):
    def test_counts_unique_threshold_crossings_and_marks_gaps(self):
        healthy = {step: {"A1": 15.0, "B1": 10.0} for step in range(4)}
        candidate = {
            0: {"A1": 11.0, "B1": 8.0}, 1: {"A1": 5.0, "B1": 8.0},
            2: {"A1": 13.0}, 3: {"A1": 14.0, "B1": 8.0},
        }
        impact = calculate_impact({0: 13.0, 1: 9.0, 2: None, 3: 11.0}, dict.fromkeys(range(4), 10.0),
                                  healthy, candidate, [0, 1, 1, 2, 3])
        self.assertEqual(impact.unexplained_litres, 1200)
        self.assertEqual(impact.affected_nodes, ("A1",))
        self.assertEqual(impact.flow_gap_steps, (2,))
        self.assertEqual(impact.pressure_gap_steps, (2,))
        self.assertEqual((impact.valid_flow_intervals, impact.valid_service_intervals), (3, 3))

    def test_unavailable_volume_and_final_endpoint(self):
        self.assertIsNone(calculate_impact({}, {}, {}, {}, [0]).unexplained_litres)
        with self.assertRaisesRegex(ValueError, "0 through 11"):
            calculate_impact({}, {}, {}, {}, [12])


class BundleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        work = cls.enterClassContext(tempfile.TemporaryDirectory(prefix="jaldrishti-tests-"))
        root = Path(work)
        # The offline generator must not need HTTP or any other socket connection.
        with patch("socket.socket.connect", side_effect=AssertionError("Unexpected network use")):
            cls.public, cls.private = generate(root / "share", root / "evaluator", profile="legacy")

    def test_epanet_roundtrip_and_export_sizes(self):
        report = read_json(self.public / "validation.json")
        self.assertEqual(report["validated_steps"], 13)
        self.assertEqual(report["epanet_version"], "2.2")
        self.assertLess(report["max_pressure_difference_m"], report["pressure_tolerance_m"])
        self.assertLess(report["max_pipe_flow_difference_lps"], report["flow_tolerance_lps"])
        self.assertLess(report["max_inlet_flow_difference_lps"], report["flow_tolerance_lps"])
        self.assertLess(report["max_healthy_balance_error_lps"], report["mass_balance_tolerance_lps"])
        self.assertIn("[PIPES]", (self.public / "healthy.inp").read_text())
        self.assertEqual(len(read_csv(self.public / "nodes.csv")), 13)
        self.assertEqual(len(read_csv(self.public / "pipes.csv")), 12)
        self.assertEqual(len(read_csv(self.public / "sensors.csv")), 4)
        self.assertEqual(len(read_csv(self.public / "healthy_pipe_flows.csv")), 13 * 12)
        self.assertEqual(len(read_csv(self.public / "healthy_node_heads.csv")), 13 * 12)
        self.assertEqual(len(read_csv(self.public / "pressure_signatures.csv")), 27 * 13)
        candidate_heads = read_csv(self.public / "candidate_node_heads.csv")
        self.assertEqual(len(candidate_heads), 27 * 13 * 12)
        self.assertTrue(any(float(row["pressure_head_m"]) < SERVICE_PRESSURE_M for row in candidate_heads))
        self.assertEqual(len(read_json(self.public / "landmarks.geojson")["features"]), 5)
        self.assertEqual(read_json(self.public / "manifest.json")["files"], sorted(p.name for p in self.public.iterdir()))

    def test_signatures_match_solved_pressure_deficits(self):
        baseline = read_json(self.public / "healthy_baseline.json")
        pressure = {(row["candidate_id"], int(row["step"]), row["node_id"]): float(row["pressure_head_m"])
                    for row in read_csv(self.public / "candidate_node_heads.csv")}
        for row in read_csv(self.public / "pressure_signatures.csv"):
            step = int(row["step"])
            for index, node in enumerate(("A3", "B3", "C3"), start=1):
                observed_drop = baseline[step]["head_m"][index - 1] - pressure[row["candidate_id"], step, node]
                self.assertAlmostEqual(float(row[f"delta_p{index}_m"]), observed_drop, delta=0.000002)

    def test_blind_observations_and_private_truth(self):
        observations = read_json(self.public / "blind_runs.json")
        truth = read_csv(self.private / "truth.csv")
        validate_replay(observations, 12)
        self.assertEqual(self.public.name, self.private.name)
        self.assertEqual(Counter(row["evaluation_group"] for row in truth), EXPECTED_BLIND_GROUPS)
        self.assertEqual(Counter(row["zone"] for row in truth if row["is_leak"] == "True"), {"A": 2, "B": 2, "C": 2})
        self.assertEqual({row["run"] for row in observations}, {row["run"] for row in truth})
        self.assertTrue(any(int(row["true_affected_node_count_30min"]) > 0 for row in truth))
        gaps = {row["run"] for row in observations if None in row["head_m"]}
        self.assertEqual(gaps, {row["run"] for row in truth if row["evaluation_group"] == "offline"})
        self.assertEqual(sum(row["P1_head_m"] == "" or row["P2_head_m"] == "" or row["P3_head_m"] == ""
                             for row in read_csv(self.public / "blind_runs.csv")),
                         sum(None in row["head_m"] for row in observations))
        for row in truth:
            self.assertEqual(float(row["true_litres_30min"]) > 0, row["is_leak"] == "True")
            self.assertLessEqual(float(row["true_litres_30min"]), float(row["true_litres_60min"]))
            self.assertEqual(int(row["scoring_start_step"]), SCORING_STEPS.start)
            self.assertEqual(int(row["scoring_stop_step_exclusive"]), SCORING_STEPS.stop)
        self.assertEqual({file.name for file in self.private.iterdir()}, {"truth.csv", "private_scenarios.json"})
        self.assertFalse(self.private.is_relative_to(REPO))
        self.assertFalse((self.public / "truth.csv").exists())
        self.assertFalse((self.public / "private_scenarios.json").exists())

    def test_private_scenarios_repeat_only_with_the_same_seed(self):
        network = build_network()
        first = hidden_cases(network, random.Random(42))
        self.assertEqual(first, hidden_cases(network, random.Random(42)))
        self.assertFalse(first.keys() & hidden_cases(network, random.Random(43)).keys())
        self.assertEqual(len(first), 12)

    def test_paths_and_duplicate_replay_rows_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "outside"):
            validate_directories(self.public, REPO / "digital_twin" / "local-truth")
        with self.assertRaisesRegex(ValueError, "separate"):
            validate_directories(self.private.parent, self.private)
        with self.assertRaisesRegex(ValueError, "frontend"):
            validate_directories(REPO / "app" / "dist", self.private)
        rows = read_json(self.public / "healthy_baseline.json")
        self.assertEqual([row["step"] for row in rows], list(STEPS))
        with self.assertRaisesRegex(ValueError, "unique"):
            validate_replay([*rows, rows[0]], 1)
