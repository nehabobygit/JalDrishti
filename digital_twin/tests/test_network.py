import json
import shutil
import subprocess
import unittest

from digital_twin.network import REPO, SOURCE, build_network, network_geojson


NODE = shutil.which("node") or shutil.which("node.exe")


class NetworkTests(unittest.TestCase):
    def test_graph_assets_and_gauge_locations(self):
        network = build_network()
        self.assertEqual(len(network.junctions), 12)
        self.assertEqual(network.graph.number_of_edges(), 12)
        self.assertEqual(len(network.unmonitored), 9)
        self.assertEqual(network.sensors["Q0"]["pipe_ids"], ["A-1", "B-1", "C-1"])
        self.assertEqual(network.sensors["Q0"]["node_id"], SOURCE)
        self.assertEqual([network.sensors[p]["node_id"] for p in ("P1", "P2", "P3")], ["A3", "B3", "C3"])
        self.assertTrue(all(100 < edge["length_m"] < 270 for _, _, edge in network.graph.edges(data=True)))
        self.assertTrue(all(700 < node["elevation_m"] < 1000 for _, node in network.graph.nodes(data=True)))

    @unittest.skipUnless(NODE, "Node is needed to execute the existing map fixture")
    def test_exact_frontend_geometry(self):
        script = """
            import fs from 'node:fs';
            const source = fs.readFileSync('app/src/mock/network.js', 'utf8');
            const fixture = await import('data:text/javascript,' + encodeURIComponent(source));
            console.log(JSON.stringify(fixture));
        """
        fixture = json.loads(subprocess.check_output(
            [NODE, "--input-type=module", "-e", script], cwd=REPO, text=True,
        ))
        network = build_network()
        self.assertEqual(fixture["center"], network.site["center"])
        self.assertEqual(fixture["labels"], network.site["landmarks"])
        for sensor in fixture["stations"]:
            at = network.graph.nodes[network.sensors[sensor["id"]]["node_id"]]["at"]
            self.assertEqual([round(value, 8) for value in sensor["at"]], at)
        lines = [item for item in network_geojson(network)["features"] if item["geometry"]["type"] == "LineString"]
        for line, branch in zip(lines, fixture["branches"], strict=True):
            self.assertEqual(line["properties"]["zone"], branch["zone"])
            self.assertEqual(line["geometry"]["coordinates"],
                             [[round(value, 8) for value in at] for at in branch["path"]])
