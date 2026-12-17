"""Analytical checks for the supplementary pipe-friction equations."""

import math
import unittest

from .darcy_weisbach import G_EPANET, MATERIALS, NU_WATER, darcy_loss, friction_factor, regime


class DarcyWeisbachTests(unittest.TestCase):
    def test_regime_boundaries_and_zero_flow(self):
        self.assertEqual([regime(value) for value in (0, 1999.9, 2000, 3999.9, 4000)],
                         ["laminar", "laminar", "transitional", "transitional", "turbulent"])
        self.assertEqual(darcy_loss(0, 100, 0.1, 0, 0, NU_WATER), (0, None))

    def test_laminar_loss_matches_hagen_poiseuille_in_both_directions(self):
        flow, length, diameter = 0.000005, 100, 0.1
        expected = 128 * NU_WATER * length * flow / (math.pi * G_EPANET * diameter ** 4)
        for signed_flow, target in ((flow, expected), (-flow, -expected)):
            with self.subTest(flow=signed_flow):
                for roughness in (0, 0.00025908):
                    actual, _ = darcy_loss(signed_flow, length, diameter, roughness, 0, NU_WATER)
                    self.assertAlmostEqual(actual, target, delta=1e-14)

    def test_transition_matches_epanet_reference_polynomial(self):
        for reynolds in (2000, 2500, 3000, 3500, 3999):
            for roughness_mm in MATERIALS.values():
                relative_roughness = roughness_mm / 1000 / 0.035
                # The expanded Dunlop polynomial in EPANET 2.2 hydcoeffs.c.
                r = reynolds / 2000
                ab = 5.74 / 4000 ** 0.9
                aa = -3.6 / math.log(10)
                y2 = relative_roughness / 3.7 + ab
                y3 = -2 * math.log10(y2)
                fa = y3 ** -2
                fb = fa * (2 + aa * ab / (y2 * y3))
                expected = ((7 - 17 * r + 13 * r ** 2 - 3 * r ** 3) * fa
                            + (-1 + 2.5 * r - 2 * r ** 2 + 0.5 * r ** 3) * fb
                            + 0.128 * r - 0.128 * r ** 2 + 0.032 * r ** 3)
                with self.subTest(reynolds=reynolds, roughness_mm=roughness_mm):
                    self.assertAlmostEqual(friction_factor(reynolds, relative_roughness), expected, delta=1e-14)

    def test_reference_unit_conversions(self):
        self.assertAlmostEqual(NU_WATER, 1.02193344e-6, delta=1e-16)
        self.assertAlmostEqual(G_EPANET, 9.81456, delta=1e-12)
        for material, expected in zip(MATERIALS, (0.001524, 0.04572, 0.25908)):
            with self.subTest(material=material):
                self.assertAlmostEqual(MATERIALS[material], expected, delta=1e-12)
