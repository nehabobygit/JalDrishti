"""Regression tests for independent validation and the evaluator boundary."""

import random
import tempfile
import unittest
from pathlib import Path

from ..calibration import physical_leak_profiles
from ..citywide.model import build_city
from ..references import load_references
from ..scenarios import NORMAL
from .__main__ import DEFAULT_BUNDLE
from .baseline import demand_error, geometry
from .checks import head_bar, impact, rate_lps, unit_rows, valued_loss
from .evaluation import REPOSITORY, check_locations, design
from .hydraulics import Solver, max_balance, pdd_fraction
from .provenance import audit_sources
from .scenarios import check_missing_behavior


class UnitValidationTests(unittest.TestCase):
    def test_each_conversion_vector(self):
        for row in unit_rows():
            with self.subTest(check=row["check"]):
                self.assertEqual(row["status"], "pass")

    def test_unit_conversion_and_pressure_inverse(self):
        self.assertAlmostEqual(rate_lps(28.8, "MLD"), 1000 / 3)
        self.assertAlmostEqual(rate_lps(0.000125, "m³/s"), 0.125)
        self.assertAlmostEqual(rate_lps(7.5, "L/min"), .125)
        self.assertAlmostEqual(head_bar(10.197162129779), 1)
        with self.assertRaises(KeyError):
            rate_lps(1, "L")

    def test_impact_interval_deduplication_and_pressure_boundary(self):
        prior = {4: {"A": 12, "B": 11.9}, 5: {"A": 13, "B": 15}}
        after = {4: {"A": 11.9, "B": 10}, 5: {"A": 12, "B": None}}
        result = impact(prior, after, {4: 2, 5: 2}, {4: 3, 5: None}, (4, 4, 5), ("A", "B"), 12)
        self.assertEqual(result, (300.0, ("A",), (5,), (5,)))
        self.assertEqual(check_missing_behavior()["status"], "pass")
        with self.assertRaises(ValueError):
            impact(prior, after, {}, {}, (12,), ("A",), 12)

    def test_financial_projection_uses_physical_volume(self):
        result = valued_loss([.1, 0, .2, 0, 0, 0], 28)
        self.assertAlmostEqual(result["physical_litres_30min"], 90)
        self.assertAlmostEqual(result["physical_cost_inr_30min"], 2.52)
        self.assertAlmostEqual(result["litres_per_day_if_sustained"], 4320)

    def test_pdd_piecewise_response(self):
        self.assertEqual([pdd_fraction(h, 0, 16, .5) for h in (-1, 0, 4, 16, 85)], [0, 0, .5, 1, 1])


class NetworkValidationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.references = load_references()
        cls.network, _, _ = build_city(cls.references)
        cls.solver = Solver(DEFAULT_BUNDLE / "healthy.inp", cls.network)

    def test_geometry_and_demand_parity(self):
        checks, heads, demand = geometry(self.solver, DEFAULT_BUNDLE, self.references)
        self.assertTrue(all(row["status"] in {"pass", "warning"} for row in checks), checks)
        self.assertEqual(len(heads), 9)
        self.assertAlmostEqual(demand["domestic"] * 86400, 78000)
        self.assertAlmostEqual(demand["industrial"] / demand["domestic"], 618 / 16992)

    def test_independent_normal_mass_and_delivery(self):
        states = self.solver.solve(NORMAL)
        self.assertEqual(len(states), 13)
        self.assertLess(max(max_balance(self.network, states).values()), .002)
        self.assertLess(demand_error(self.solver, states, NORMAL), .00001)

    def test_blind_design_covers_all_zones_and_hides_answers(self):
        profiles = physical_leak_profiles(self.references, 30)
        cases = design(self.network, profiles, random.Random(921))
        self.assertEqual(len({run for run, *_ in cases}), 13)
        self.assertEqual({zone for _, zone, case, _ in cases if case.leak_node}, set(self.network.zones))
        for run, _, case, stop in cases:
            self.assertRegex(run, r"^r[a-f0-9]{32}$")
            if case.leak_node:
                self.assertGreater(stop, case.leak_start)
                self.assertLessEqual(stop, 12)
        with tempfile.TemporaryDirectory() as root:
            public = Path(root) / "public"
            evaluator = Path(root) / "answers"
            self.assertEqual(check_locations(public, evaluator), (public.resolve(), evaluator.resolve()))
            with self.assertRaises(ValueError):
                check_locations(public, public / "answers")
            with self.assertRaises(ValueError):
                check_locations(public, REPOSITORY / "answers")

    def test_source_mapping_rejects_unavailable_originals(self):
        with tempfile.TemporaryDirectory() as root:
            with self.assertRaises(FileNotFoundError):
                audit_sources(self.references, Path(root))


if __name__ == "__main__":
    unittest.main()
