"""Integration tests for Python dashboard adapter, MQTT packet contract, and processed refs."""

from __future__ import annotations

import json
import unittest
from pathlib import Path

from integration.dashboard_adapter import (
    adapt_analysis,
    calculate_financial_impact_inr,
    compare_leak_rate_to_reference,
    load_digital_twin_bundle,
    load_processed_references,
    load_readings,
)
from integration.mqtt_client import decode_packet

REPO_ROOT = Path(__file__).resolve().parent.parent.parent


class TestIntegrationAdapter(unittest.TestCase):
    """Verify processed JSON loading and telemetry/MQTT contract compatibility."""

    def test_load_processed_references(self) -> None:
        refs = load_processed_references()
        self.assertEqual(refs["avg_cost_of_water_rs_per_kl"], 28.0)
        self.assertAlmostEqual(refs["nrw_pct"], 49.2528, places=4)
        self.assertEqual(
            sorted(refs["physical_leak_rates_lps"]),
            [0.024444, 0.025, 0.038333, 0.113889],
        )

    def test_financial_and_reference_comparisons(self) -> None:
        fin = calculate_financial_impact_inr(6630.0)
        self.assertEqual(fin["cost_per_kl_inr"], 28.0)
        self.assertEqual(fin["estimated_cost_inr"], 185.64)

        self.assertEqual(compare_leak_rate_to_reference(0.01)["band"], "below")
        self.assertEqual(compare_leak_rate_to_reference(0.038333)["band"], "within")
        self.assertEqual(compare_leak_rate_to_reference(0.5)["band"], "above")

    def test_load_readings_and_mqtt_contract(self) -> None:
        r17 = load_readings(REPO_ROOT / "data" / "readings_r17.csv")
        healthy = load_readings(REPO_ROOT / "data" / "healthy_reference.csv")
        self.assertEqual(len(r17), 10)
        self.assertEqual(len(healthy), 10)
        self.assertEqual(r17[0]["run"], "r17")
        self.assertEqual(len(r17[0]["head_m"]), 3)

        # Common MQTT sensor packet with missing P2 (null)
        pkt = decode_packet(json.dumps({"run": "r17", "step": 6, "flow_lps": 12.5, "head_m": [28.4, None, 26.3]}))
        self.assertIsNotNone(pkt)
        self.assertIsNone(pkt["head_m"][1])

        adapted = adapt_analysis({
            "status": "Suspected leak",
            "zone": "B",
            "alternative": "A",
            "confidence": 85,
            "estimated_loss_litres": 6630,
            "affected_nodes": 4,
            "priority_score": 100,
            "reason": "Persistent residual",
            "incidents": [{"zone": "B", "lossLitres": 6630, "affectedNodes": 4, "priority": 100}],
        })
        self.assertEqual(adapted["estimated_loss_litres"], 6630)
        self.assertEqual(adapted["zone"], "B")

    def test_load_digital_twin_bundle(self) -> None:
        bundle = load_digital_twin_bundle()
        self.assertEqual(bundle["manifest"]["bundle"], "citywide-200ccc4e9834")
        self.assertEqual(bundle["manifest"]["stats"]["zones"], 9)
        self.assertEqual(bundle["manifest"]["stats"]["sensors"], 36)
        self.assertEqual(len(bundle["healthy_baseline"]), 13)
        self.assertEqual(len(bundle["example_runs"]), 494)
        self.assertEqual(len(bundle["blind_runs"]), 156)

        adapted_city = adapt_analysis({
            "status": "Suspected leak",
            "zone": "NE",
            "alternative": "CTR",
            "confidence": 80,
            "estimated_loss_litres": 1440,
            "affected_nodes": None,
            "priority_score": 60,
            "reason": "Citywide test",
            "incidents": [{"zone": "NE", "lossLitres": 1440, "affectedNodes": None, "priority": 60}],
        })
        self.assertEqual(adapted_city["zone"], "NE")
        self.assertEqual(adapted_city["incidents"][0]["zone"], "NE")


if __name__ == "__main__":
    unittest.main()
