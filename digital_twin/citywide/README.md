# Bengaluru citywide twin

This offline model represents nine areas inside OpenStreetMap's Bengaluru administrative relation **7902476**. The zones cover Central, North, Northeast, East, Southeast, South, Southwest, West and Northwest. Zone names identify approximate coverage areas. They are model supply areas with illustrative junctions, pipes, reservoirs and meters. Kengeri's original command and data remain available through `python -m digital_twin`.

## Run the offline model

Use the existing `jaldrishti-twin:py312-amd64` Docker image, or build the base image from `digital_twin/Dockerfile`. Run from the repository root in PowerShell. The solver uses the packaged geography cache with networking disabled. Use a private host directory outside the checkout for the evaluator key.

```powershell
$repo = (Get-Location).Path
$share = (New-Item -ItemType Directory -Force -Path digital_twin/output).FullName
$truth = (New-Item -ItemType Directory -Force -Path "$env:LOCALAPPDATA/JalDrishti/evaluator").FullName
docker run --rm --pull never --platform linux/amd64 --network none `
  --mount "type=bind,source=$repo,target=/workspace,readonly" `
  --mount "type=bind,source=$share,target=/share" `
  --mount "type=bind,source=$truth,target=/evaluator" `
  jaldrishti-twin:py312-amd64 python -m digital_twin.citywide --output-dir /share --truth-dir /evaluator
```

The output includes network and sensor tables, GeoJSON for the boundary, road references and simulated assets, a healthy EPANET INP, and convergence and mass-balance diagnostics. Native replay files contain `run`, `step`, and a `sensors` object keyed by unique IDs such as `BLR-N-Q0` and `BLR-N-P2`. Each run has 13 steps, five supply minutes apart. Missing pressure observations are JSON `null`. The blind observations carry no scenario labels. The external evaluator bundle is matched by bundle name and holds scenario and leakage truth.

To adapt already generated samples to the existing replay contract, use `python -m digital_twin.citywide.replay --bundle <citywide-bundle> --zone N --output-dir <separate-directory>` in the solver environment. The command writes JSON and CSV with that zone's meter as Q0 and its three gauges ordered P1–P3. Give each zone a separate import or selection. The projection preserves run IDs, steps and gaps. It requires no new solve.

| Files | Contents |
|---|---|
| `boundary.geojson`, `road_corridors.geojson`, `geography.json` | Administrative outline, selected road corridors, source metadata and checksums |
| `network.geojson`, `nodes.csv`, `pipes.csv`, `sensors.csv`, `demand_allocation.csv` | Synthetic model assets and allocation |
| `healthy.inp`, `validation.json`, `kengeri_comparison.json` | EPANET healthy cross-check, network statistics and Kengeri comparison |
| `healthy_baseline.json`, `normal_baseline.json`, `example_runs.json`, `blind_runs.json` | Precomputed native citywide replay |
| `healthy_node_heads.csv`, `candidate_node_heads.csv` | Solved pressure head in metres for every junction and step, using the Kengeri head table schema |
| `example_scenarios.csv`, `pressure_signatures.csv`, `zone_impact.csv` | Labelled examples, candidate residuals, and 30-minute impact by supply zone |
| `sensor_coverage.csv`, `leak_sensor_sensitivity.csv` | Distance to a zone gauge, which junctions lack a gauge, and signal-to-noise checks at unmonitored junctions |
| `model_assumptions.json`, `manifest.json` | Reference values, simulation choices, sensor catalog and file inventory |

The [analytics handoff](ANALYTICS_HANDOFF.md) covers candidate joins, affected-node intervals, sensor noise and evaluator separation.

## Geography and assumptions

- Road data includes mapped trunks, primary, secondary and tertiary roads and their links. OSMnx loads the extract, and the cache retains chosen corridors from the largest connected road component inside the municipal boundary. Routes use the full sampled-road lengths in the solver and geometry simplified by 10 m for display. Parallel synthetic pipes can share mapped corridors. Road crossings and route overlaps do not automatically create pipe junctions. Reservoirs are colocated with modeled hubs, with conceptual 60 m inlet pipes represented in the model tables and INP. [OpenStreetMap attribution](https://www.openstreetmap.org/copyright) · [Boundary relation](https://www.openstreetmap.org/relation/7902476)
- Elevations are surface estimates from the nearest pixel of AWS Terrarium zoom 11 tiles, approximately 75 m ground sample spacing around Bengaluru. They are rounded to metres. Pipe invert elevations and actual reservoir operating levels would need to come from utility surveys and telemetry. [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)
- Demand represents **1,200 assumed residents per zone**, or **10,800 total** across the sampled service areas. It uses the supplied undated **65 L/person/day** as a domestic proxy and the same reported metered volume ratios as the Kengeri reference model. Domestic demand is equal across a zone's five junctions. Non-domestic demand uses weights 3:2:1 across the hub and two satellite junctions, and industrial-proxy demand uses weights 2:1 across the remaining satellites. These weights carry no observed land-use claims. The model transfers the source ratios and case-study leak rates, with no citywide population total assigned to the sampled network.
- The model uses fixed-head reservoirs at 32 m above the highest modeled junction ground in their zones, with check-valved feeds and high-resistance 35 mm inter-zone links representing limited transfer. WNTR uses pressure-dependent demand and its default Hazen–Williams equation. Newton backtracking starts after two iterations. EPANET independently checks the healthy run. Candidate and incident simulations use the four physical case-study rates and 30 m reference head to size openings. Leakage rates change with solved pressure. Actual service reliability, operating heads, pipe sizes and controls require local instruments and BWSSB records.
- Sensor coverage reports mapped distance through the synthetic pipes. The **1.8 km** flag is a heuristic. The **3σ** sensitivity flag compares the modeled pressure and flow residuals with assumed detector noise; it does not establish field detectability. Zone impact reports the excess at that reservoir's feeder, which can reflect transfers. Physical loss comes from solved leak discharge at its incident zone. The 30-minute estimates use **₹28/kL** as the undated reference supply cost, with minute/hour/day projections holding the average discharge constant.

## Refresh geography and run tests

`cache/boundary.geojson` and `cache/corridors.json` are sufficient for offline model generation. Full OSM XML and raw Terrarium images can be kept in `digital_twin/.runtime/citywide-download/` for reproducible refreshes. They are separate from the compact cache and replay. Build the OSMnx extension image from the same solver base.

```powershell
docker build --platform linux/amd64 -f digital_twin/citywide/Dockerfile -t jaldrishti-twin:citywide digital_twin
```

Run `python -m digital_twin.citywide.geography --raw-dir <writable-raw-dir> --cache-dir <writable-cache-dir> --download` in that environment with network access for a source refresh. Use an empty raw directory to obtain a fresh snapshot. Omit `--download` to rebuild offline from an existing `boundary.json`, `roads.osm`, `roads-source.txt`, and `dem/` directory. The supplied cache records the road extract date, source checksums and OSM attribution.

Run `python -m unittest discover -s digital_twin/tests -v` for Kengeri regressions with the base image. Run `python -m unittest discover -s digital_twin/tests/citywide -v` with the OSMnx image for polygon, topology, sensor, WNTR and replay tests. The existing frontend coordinate test runs on a host with Node installed.
