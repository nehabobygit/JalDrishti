# JalDrishti digital twin

The [Bengaluru citywide twin](citywide/README.md) runs separately from this Kengeri model and can export the same Q0/P1–P3 replay format for a selected city zone.

This package generates the Member 2 data handoff for the simulated Kengeri network. It uses the existing OpenStreetMap-derived basemap and map coordinates, samples approximate ground elevations from the bundled terrain image, and models the illustrated assets with NetworkX, WNTR, and EPANET 2.2.

## Install once

Run these commands from the repository root using Python **3.12.10**. On Windows, the WNTR 1.5.0 wheel is x64. On Windows ARM64, use an x64 Python 3.12.10 interpreter under emulation. If `py` points to an inaccessible WindowsApps alias, invoke the desired `python.exe` by its full path in the virtual environment creation command. [Python release](https://www.python.org/downloads/release/python-31210/) · [WNTR wheels](https://pypi.org/project/wntr/1.5.0/#files)

```powershell
py -0p
py -3.12 --version
py -3.12 -m venv digital_twin/.venv
& ./digital_twin/.venv/Scripts/python.exe -m pip install -r digital_twin/requirements.txt
```

If using uv on Windows ARM64, use `uv venv --python cpython-3.12.10-windows-x86_64-none --seed digital_twin/.venv` for the virtual environment step. On macOS or Linux, use `python3.12 -m venv digital_twin/.venv` and `digital_twin/.venv/bin/python` for subsequent commands.

If Windows Application Control blocks WNTR’s native extensions, use the Linux x64 container in the next section. WNTR 1.5.0 ships an x64 EPANET library for Linux. An ARM64 WSL Python environment needs a native build of that library. [WNTR Linux ARM64 issue](https://github.com/USEPA/WNTR/issues/584)

## Generate and test

Use an evaluator-controlled directory outside the checkout and any shared frontend or detector input directory. On Windows, use `$env:LOCALAPPDATA` for a persistent local directory or substitute another evaluator-controlled path. Run the generation command from the repository root whenever a new blind pack is needed.

```powershell
& ./digital_twin/.venv/Scripts/python.exe -m digital_twin --truth-dir "$env:LOCALAPPDATA/JalDrishti/evaluator"
```

The command works offline after installation. It prints the paths of a new, matching pair of `bundle-…` directories. Share the bundle in `digital_twin/output/` with module owners. Give the evaluator private access to `truth.csv` and `private_scenarios.json` in the external directory. Each invocation draws fresh opaque run IDs and scenarios. Keep input predictions frozen before the evaluator reveals the answers. Keep a bundle ID with recorded predictions so the evaluator uses the matching key.

The default `--profile bengaluru` uses `data/Bengaluru_Water.csv` with the simulated Kengeri configuration. The published [shareable bundle](output/bundle-69722e85118a/) includes its paired `comparison.json`. Use `--profile legacy` to regenerate the original junction demands and synthetic opening library. Pass `--compare-bundle` the path to a local legacy bundle to rerun the comparison. In Docker, use the bundle's path under `/share`. Each generation creates a fresh local bundle. The output rules in `.gitignore` allow the reviewed shareable bundle into Git.

```powershell
& ./digital_twin/.venv/Scripts/python.exe -m unittest discover -s digital_twin/tests -v
```

The suite checks the complete offline export with outbound Python socket connections disabled. With Node installed it also evaluates the existing JavaScript map fixture and compares all branch, sensor, and landmark coordinates. The generator itself needs only the Python environment and the bundled map inputs.

## Linux x64 container on Windows

With Docker Desktop running, build the isolated Python environment once. From the repository root in PowerShell, set the two output paths. The evaluator path must be outside the repository, including when its host path is mounted as `/evaluator`.

```powershell
docker build --platform linux/amd64 -t jaldrishti-twin:py312-amd64 digital_twin
$repoPath = (Get-Location).Path
$sharePath = (New-Item -ItemType Directory -Force -Path digital_twin/output).FullName
$truthPath = (New-Item -ItemType Directory -Force -Path "$env:LOCALAPPDATA/JalDrishti/evaluator").FullName
```

Generate the data with this command. It runs with networking disabled and a read-only repository mount. It writes only to the two output mounts.

```powershell
docker run --rm --pull never --platform linux/amd64 --network none `
  --mount "type=bind,source=$repoPath,target=/workspace,readonly" `
  --mount "type=bind,source=$sharePath,target=/share" `
  --mount "type=bind,source=$truthPath,target=/evaluator" `
  jaldrishti-twin:py312-amd64 python -m digital_twin --output-dir /share --truth-dir /evaluator
```

Run the solver and export tests in the container and the two geographic tests on the host, where Node is available.

```powershell
docker run --rm --pull never --platform linux/amd64 --network none `
  --mount "type=bind,source=$repoPath,target=/workspace,readonly" `
  jaldrishti-twin:py312-amd64 python -m unittest discover -s digital_twin/tests -v
& ./digital_twin/.venv/Scripts/python.exe -m unittest discover -s digital_twin/tests -p test_network.py -v
```

## Data handoff

| Consumer | Shareable files |
|---|---|
| Network | `nodes.csv`, `pipes.csv`, `sensors.csv`, `network.geojson`, `landmarks.geojson`, `geography.json`, `demand_allocation.csv`, `healthy.inp`, `validation.json` |
| Monitor and detection | `healthy_baseline.json` or `.csv`, `normal_baseline.json` or `.csv`, `example_runs.json` or `.csv`, `example_scenarios.csv`, `blind_runs.json` or `.csv` |
| Localisation | `pressure_signatures.csv`, `leak_detectability.csv`, the healthy baseline, and the observed sample stream |
| Service impact and queue | `healthy_node_heads.csv`, `candidate_node_heads.csv`, `example_impact.csv`, `example_physical_water_loss.csv`, the healthy baseline, and the flagged steps supplied by detection |
| Scenario and evaluation | `manifest.json`, `blind_runs.json` or `.csv`, and the separate evaluator-only bundle after predictions are frozen |
| Reference review | `reference_audit.json`, `model_assumptions.json`, `comparison.json` when requested |

Each replay JSON row follows [FEATURE_INTEGRATION.md](../FEATURE_INTEGRATION.md). The CSV equivalent has `P1_head_m`, `P2_head_m`, and `P3_head_m` columns. An offline channel is a JSON `null` or an empty CSV cell. The join key is `(run, step)`. There are 13 samples, from minute 0 through minute 60. Step 12 is the endpoint, so the 60-minute volume uses only steps 0–11.

`Q0` is the sum of signed flow leaving the reservoir along its outlet links. Kengeri's `P1` through `P3` report metres of gauge pressure head at `A3`, `B3`, and `C3`. The INP `Head` output represents elevation plus gauge pressure head. Node head tables use `pressure_head_m`. `delta_p1_m` through `delta_p3_m` are **healthy minus candidate** for the same step. `delta_flow_lps` is **candidate minus healthy**. The Kengeri library uses four case-study rates and three legacy synthetic openings at each of nine unmonitored junctions. Filter `leak_basis` when comparing those two families. Blind observations use fresh timings, demands, noise and opaque IDs. The evaluator bundle holds the scenario classes and truth.

`calculate_impact()` accepts the detector's flagged intervals and matched healthy and candidate series. It integrates positive Q0 residuals over valid five-minute intervals, records missing flow and node-pressure intervals, and counts each newly sub-threshold junction once. The example table uses the same minute 20–50 window for each example, with that window provided as the set of intervals to score. Its litres measure unexplained inflow, which can also rise during a legitimate demand spike. The evaluator key contains actual pressure-dependent leak discharge integrated over that same window and over the full hour. It measures true service impact against a private solve with the same demand and the leak disabled.

## Bengaluru reference use

| Input in the supplied CSV | Use |
|---|---|
| System key figures source rows 2, 13 and 14. Served population **8.5 million**, per-capita consumption **65 L/person/day**, average water cost **₹28/kL** | Served population provides the denominator for the local population share. The model uses the undated per-capita value as a domestic-consumption proxy and the undated cost as a supply-cost proxy. |
| Consumption category source rows 2–5. **16,992 ML** domestic, **1,623 ML** non-domestic, **2,194 ML** partial non-domestic, **618 ML** industries/BIAL/others | Ratios to domestic are **3,817 / 16,992** for combined non-domestic and **618 / 16,992** for the grouped industrial proxy. The report period is unspecified, so the ratios are transferred without treating the volumes as a daily rate. |
| Consumption table's reported totals. **50.75%** accounted and **49.25%** NRW | Audit context only. NRW includes physical losses, apparent losses and unbilled authorized consumption. The model assigns no portion of city NRW to Kengeri leaks. |
| Case-study source rows 5, 4, 6 and 7. **88, 90, 138, and 410 L/h** mean reported water savings with measured sample counts **215, 81, 714, and 37** | Two minor cases, one moderate, and one major respectively. The model uses these physical-work categories as nominal leak-flow proxies. Billing or usage cases of **100 and 400 L/h** are excluded from physical leak modelling. |
| Requirements table, **2011**, **2021**, and **2031–2051** | Reconciliation only. The older dated values have unverified observation status. The 2031–2051 planning projections and inconsistent annual and shortfall figures stay in the audit with every supplied value. |

The Kengeri configuration assumes **2,400 residents**, or approximately **0.0282%** of the undated served population. The domestic component is the local resident count × 65 L/person/day. The model scales the other categories by the metered volume ratios. It allocates domestic demand equally across the 12 junctions and uses the explicitly configured non-domestic and industrial weights for the other two categories. A zero weight means that category receives no demand at that junction. All three categories use the same simulated time profile. These allocations are scenario assumptions. [BWSSB catalog](https://data.opencity.in/dataset/bwssb-data)

WNTR computes physical discharge from the opening area and solved local pressure. The model converts each source rate to an area using **30 m** of assumed reference pressure and a discharge coefficient of **0.75**. The supplied case study does not give the corresponding reference pressure. `leak_detectability.csv` compares the largest single-channel signal in steps 4–9 to the assumed noise scales of **0.06 L/s** at Q0 and **0.08 m** at each gauge. It flags a simple three-standard-deviation threshold and compares the same-step signal with a **5%** legitimate demand increase. This is a simulated single-snapshot sensitivity check, with the exact healthy model known. It makes no claim about field detection probabilities or multistep aggregation. [Water-savings case study catalog](https://events.development.asia/materials/20181005/cases-study-india-non-revenue-water)

Physical loss is integrated from WNTR leak discharge across the scoring window. Minute, hour and day values extrapolate the 30-minute average at unchanged pressure and continuous supply. The daily value assumes 24 hours of discharge. INR estimates are litres ÷ 1,000 × ₹28 and represent a reference supply cost. Unexplained inlet volume remains a separate measure that can include legitimate changes in demand.

## Neighbourhood configurations and expansion

Run `--site path/to/site.json` for each independently supplied neighbourhood. Use `kengeri.json` as the schema reference. Supply a unique `site_id`, area, inlet and radial `paths`, with one source, path-length-matched diameter and legacy demand arrays, roughness, and explicit P1–P3 junction mappings. Arrays can be shared across branches with equal length or keyed by zone. Junction IDs are the zone plus the one-based path position. For geographic inputs, supply per-node `elevations_m`, or a local Terrarium raster and its tile metadata. Vector basemap content and landmarks are optional context. Provide `demand_profile` with a local population assumption, category weights, and an assumed leak reference pressure. Additional sites use their own bundle and geometry while preserving the Q0/P1–P3 replay schema.

Citywide calibration needs verified utility GIS or INP data with pipe and valve coordinates, topology, lengths, diameters, materials and operating states. It also needs service boundaries and district meters, local household and business/industrial demand, seasonally matched demand and supply schedules, reservoir and tank levels, pump curves and controls, measured elevations and boundary heads, synchronized pressure and flow histories with meter accuracy, and independently located leak and repair records. Water-balance components and dated cost data are needed to distinguish physical losses, unauthorized consumption, metering error, and unbilled use. The current simulator runs independent radial neighbourhoods with one fixed-head source per model. Kengeri pipe paths are illustrative.

## Model scope

- `kengeri.json` records the exact basemap snapshot, terrain tile, and existing place and route anchors. `geography.json` records hashes of the bundled source files. `landmarks.geojson` is the geographic label overlay and `network.geojson` contains simulated pipes and junctions. [OpenStreetMap attribution](https://www.openstreetmap.org/copyright)
- The elevation is a rounded terrain estimate used for the network model. Pipe diameters, roughness, demands, and reservoir head are simulation assumptions. Lengths are calculated from the existing paths. The signed direction of each pipe follows its upstream-to-downstream graph orientation.
- Each observation interval is modelled as a steady state with constant demand and leak opening for that interval. Ordinary refill and short consumption spikes change legitimate demand. Leaks discharge through a WNTR pressure-dependent opening. A gradual leak increases opening area over successive steps. Noise and outages affect only the exported observations. [WNTR hydraulics](https://usepa.github.io/WNTR/hydraulics.html)
- EPANET solves the exported healthy-refill INP and is checked against WNTR at all 13 steps. Leak and spike scenarios use WNTR. The fixed-head reservoir and radial layout limit cross-branch interactions from a local event. The model approximates rooftop refill as demand and uses a 12 m demonstration service threshold. Field calibration, rooftop storage dynamics, pressure transients, and frontend replay wiring are outside this implementation.
