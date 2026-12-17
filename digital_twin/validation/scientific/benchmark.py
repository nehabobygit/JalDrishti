"""Compare the standard EPA tutorial network with its published rounded report."""

import hashlib
import re
from pathlib import Path

import wntr

from .hydraulic_checks import comparison, solve


DIRECTORY = Path(__file__).with_name("benchmark")
INPUT = DIRECTORY / "tutorial.inp"
REPORT = DIRECTORY / "tutorial_reference.txt"
SHA256 = {
    INPUT: "cb9e95ac7e23047c692a3218f019ccc0f824260e74a9b6e3593c8761628c0798",
    REPORT: "f2e9e7a94d606ef2b52992b4abd5ebea25a8d4de6005b814de7584f61495b07a",
}
FOOT_M = .3048
US_GALLON_M3 = .003785411784
PSI_PER_FOOT = .4333


def published_rows():
    table, time = "", 0
    for line in REPORT.read_text(encoding="utf-8").splitlines():
        title = re.search(r"(Node|Link) Results at (\d+):(\d+):(\d+) hrs:", line)
        if title:
            table = title[1]
            h, m, s = map(int, title.group(2, 3, 4))
            time = h * 3600 + m * 60 + s
            continue
        parts = line.split()
        if table and len(parts) >= 4 and parts[0].isdigit():
            yield table, time, parts[0], tuple(map(float, parts[1:4]))


def benchmark_rows():
    for path, expected in SHA256.items():
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError(f"EPA benchmark file changed: {path.name}")
    reference = list(published_rows())
    if len(reference) != 21:
        raise ValueError("Expected 14 node rows and 7 link rows in the published tutorial report")
    for engine in ("WNTR", "EPANET 2.2"):
        model = wntr.network.WaterNetworkModel(str(INPUT))
        result = solve(model, engine)
        for table, time_s, asset, values in reference:
            evidence = "EPA tutorial.out; published to two decimal places"
            if table == "Node":
                expected = (values[0] * US_GALLON_M3 / 60 * 1000, values[1] * FOOT_M, values[2] / PSI_PER_FOOT * FOOT_M)
                actual = tuple(result.node[key].at[time_s, asset] for key in ("demand", "head", "pressure"))
                fields = (("demand", "L/s", actual[0] * 1000), ("hydraulic head", "m", actual[1]),
                          ("gauge head", "m", actual[2]))
                tolerances = ((.005 * US_GALLON_M3 / 60 * 1000, .08), (.005 * FOOT_M, .05), (.005 / PSI_PER_FOOT * FOOT_M, .05))
            else:
                link = model.get_link(asset)
                head_delta = result.node["head"].at[time_s, link.start_node_name] - result.node["head"].at[time_s, link.end_node_name]
                pump = asset in model.pump_name_list
                expected = (values[0] * US_GALLON_M3 / 60 * 1000, values[1] * FOOT_M, values[2] * FOOT_M if pump else values[2])
                actual_loss = head_delta if pump else abs(head_delta) * 1000 / link.length
                fields = (("flow", "L/s", result.link["flowrate"].at[time_s, asset] * 1000),
                          ("velocity", "m/s", abs(result.link["velocity"].at[time_s, asset])),
                          ("pump head loss", "m", actual_loss) if pump else ("pipe head loss", "m/km", actual_loss))
                tolerances = ((.005 * US_GALLON_M3 / 60 * 1000, .08), (.005 * FOOT_M, .005),
                              ((.005 * FOOT_M, .05) if pump else (.005, .035)))
            for (quantity, unit, value), target, (rounding, wntr_allowance) in zip(fields, expected, tolerances, strict=True):
                # Cross-engine allowance covers different pump/tank integration rather than report rounding.
                allowance = 3 * rounding if engine == "EPANET 2.2" else max(3 * rounding, wntr_allowance)
                yield comparison(f"EPA tutorial {quantity}", "published benchmark", engine, time_s, f"{table} {asset}",
                                 unit, target, value, allowance, evidence=evidence)
