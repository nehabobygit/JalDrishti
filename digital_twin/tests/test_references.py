import csv
import json
import math
import tempfile
import unittest
from dataclasses import replace
from decimal import Decimal
from pathlib import Path

from digital_twin.calibration import (DISCHARGE_COEFFICIENT, GRAVITY_M_S2, allocate_demand, physical_leak_profiles,
                                      sustained_loss)
from digital_twin.network import build_network
from digital_twin.references import FIELDS, REFERENCE_CSV, flow_lps, load_references


class ReferenceTests(unittest.TestCase):
    def test_source_rows_units_and_audit(self):
        source = load_references()
        with REFERENCE_CSV.open(encoding="utf-8-sig", newline="") as stream:
            self.assertEqual(len(source.observations), len(list(csv.DictReader(stream))))
        codes = {issue["code"] for issue in source.audit()}
        self.assertTrue({"annual_basis_mismatch", "shortfall_mismatch", "category_total_mismatch",
                         "year_unspecified", "source_link_unsupplied"} <= codes)
        self.assertNotIn("leak_unit_mismatch", codes)
        self.assertEqual(source.require("requirements", "Bengaluru", "shortfall_reported", "MLD", 2031).value, 1450)
        self.assertEqual(source.require("requirements", "Bengaluru", "shortfall_calculated", "MLD", 2031).value, 830)
        self.assertEqual(source.require("requirements", "Bengaluru", "population", "million people", 2031).basis,
                         "planning_projection")
        self.assertEqual(source.require("system", "Average cost of water", "average_cost", "INR/kL").basis,
                         "undated_reference")
        leak = physical_leak_profiles(source, 30)["minor_service"].source
        self.assertEqual(leak.source_row, 5)
        self.assertIn("development.asia", leak.pdf_url)

    def test_missing_numeric_values_bad_units_and_conflicting_rows(self):
        row = dict(zip(FIELDS, ("system", "14", "", "Average cost of water", "average_cost", "28", "INR/kL",
                                "Undated", "", ""), strict=True))
        with tempfile.TemporaryDirectory() as temporary:
            file = Path(temporary) / "water.csv"

            def save(rows):
                with file.open("w", encoding="utf-8", newline="") as stream:
                    writer = csv.DictWriter(stream, fieldnames=FIELDS)
                    writer.writeheader()
                    writer.writerows(rows)

            for broken in (row | {"value": ""}, row | {"value": "NaN"}, row | {"unit": "INR/ML"}):
                save([broken])
                with self.assertRaisesRegex(ValueError, "CSV line 2"):
                    load_references(file)
            save([row, row | {"source_row": "15", "value": "35"}])
            source = load_references(file)
            self.assertEqual(len(source.observations), 2)
            self.assertIn("conflicting_values", {issue["code"] for issue in source.audit()})
            with self.assertRaisesRegex(ValueError, "CSV lines 2, 3"):
                source.require("system", "Average cost of water", "average_cost", "INR/kL")
            with self.assertRaisesRegex(ValueError, "Missing reference"):
                source.require("system", "Present population served", "served_population", "million people")

    def test_rate_and_cost_units(self):
        self.assertAlmostEqual(flow_lps(Decimal("410"), "L/h"), Decimal(410) / 3600)
        self.assertEqual(flow_lps(Decimal("7.5"), "L/5min"), Decimal("0.025"))
        self.assertEqual(flow_lps(Decimal("0.0864"), "MLD"), Decimal(1))
        with self.assertRaises(ValueError):
            flow_lps(1, "ML")
        costs = sustained_loss(410 / 3600, 28)
        self.assertAlmostEqual(costs["litres_per_minute"], 410 / 60)
        self.assertAlmostEqual(costs["litres_per_day_if_sustained"], 9840)
        self.assertAlmostEqual(costs["cost_inr_per_day_if_sustained"], 275.52)

    def test_local_category_allocation_and_old_profile(self):
        source = load_references()
        network = build_network()
        self.assertAlmostEqual(sum(network.graph.nodes[node]["base_demand_lps"] for node in network.junctions), 11.4)
        rows, assumptions = allocate_demand(network, source)
        self.assertEqual(assumptions["assumed_neighbourhood_residents"], 2400)
        expected_domestic = 2400 * 65
        expected_non_domestic = expected_domestic * (1623 + 2194) / 16992
        expected_industrial = expected_domestic * 618 / 16992
        self.assertAlmostEqual(sum(row["domestic_lps"] for row in rows) * 86400, expected_domestic)
        self.assertAlmostEqual(sum(row["non_domestic_lps"] for row in rows) * 86400, expected_non_domestic)
        self.assertAlmostEqual(sum(row["industrial_lps"] for row in rows) * 86400, expected_industrial)
        self.assertEqual([row["node_id"] for row in rows if row["industrial_lps"]], ["B4", "C4"])
        self.assertAlmostEqual(sum(row["total_lps"] for row in rows), assumptions["normal_total_lps"])
        network.site["demand_profile"]["assumed_residents"] = 8_500_000
        with self.assertRaisesRegex(ValueError, "smaller than the served population"):
            allocate_demand(network, source)

    def test_pressure_dependent_openings_use_only_physical_rates(self):
        source = load_references()
        rates = physical_leak_profiles(source, 30)
        self.assertEqual(sorted(profile.source.value for profile in rates.values()), [88, 90, 138, 410])
        self.assertEqual({profile.severity for profile in rates.values()}, {"minor", "moderate", "major"})
        for profile in rates.values():
            nominal = 1000 * DISCHARGE_COEFFICIENT * profile.area_m2 * math.sqrt(2 * GRAVITY_M_S2 * 30)
            self.assertAlmostEqual(nominal, profile.nominal_lps)
        # A changed converted rate cannot quietly replace a published hourly value.
        row = source.require("case_study", rates["major"].source.category, "mean_rate", "L/s")
        changed = replace(source, observations=tuple(replace(item, value=Decimal("0.15")) if item == row else item
                                                     for item in source.observations))
        with self.assertRaisesRegex(ValueError, "Conflicting rate conversions"):
            physical_leak_profiles(changed, 30)

    def test_independent_neighbourhood_configuration(self):
        # An anonymous test graph verifies configuration support without claiming actual assets.
        with tempfile.TemporaryDirectory() as temporary:
            file = Path(temporary) / "fixture.json"
            file.write_text(json.dumps({
                "site_id": "test-fixture", "area": "Anonymous test graph", "inlet": [0, 0],
                "paths": {"X": [[0.001, 0], [0.002, 0]], "Y": [[0, 0.001], [0, 0.002]]},
                "elevations_m": {"S": 10, "X1": 10, "X2": 10, "Y1": 10, "Y2": 10},
                "hydraulics": {"source_id": "S", "source_head_above_ground_m": 30,
                               "pressure_sensors": {"P1": "X1", "P2": "X2", "P3": "Y2"},
                               "pipe_diameters_m": [0.15, 0.11], "roughness_hw": 130,
                               "legacy_demands_lps": [0.6, 0.4]},
            }), encoding="utf-8")
            graph = build_network(file)
        self.assertEqual(graph.source_id, "S")
        self.assertEqual(graph.zones, ("X", "Y"))
        self.assertEqual(graph.unmonitored, ("Y1",))
        self.assertEqual(graph.sensors["Q0"]["pipe_ids"], ["X-1", "Y-1"])


class ReferencedHydraulicsTests(unittest.TestCase):
    def test_small_and_major_openings_discharge_at_solved_pressure(self):
        from digital_twin.hydraulics import MASS_BALANCE_TOLERANCE_LPS, make_model, simulate
        from digital_twin.scenarios import NORMAL, use_reference_leak

        network = build_network()
        references = load_references()
        allocate_demand(network, references)
        profiles = physical_leak_profiles(references, 30)
        model = make_model(network, NORMAL, step=0)
        categories = {term.category for term in model.get_node("B4").demand_timeseries_list if term.base_value > 0}
        self.assertEqual(categories, {"domestic", "industrial"})
        for name in ("minor_service", "major"):
            scenario = use_reference_leak(replace(NORMAL, leak_start=0, leak_node="C4"), profiles[name])
            result = simulate(network, scenario)[0]
            expected = 1000 * DISCHARGE_COEFFICIENT * scenario.leak_area_m2 * math.sqrt(
                2 * GRAVITY_M_S2 * result.pressure_m["C4"])
            self.assertAlmostEqual(result.leak_lps["C4"], expected, delta=expected * 0.001)
            self.assertLess(result.balance_error_lps, MASS_BALANCE_TOLERANCE_LPS)
