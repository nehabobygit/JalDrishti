# Hydraulic assumptions and limits

The input is the published citywide `healthy.inp` with nine zones, 45 junctions, nine constant-head reservoirs, 65 pipes and 36 virtual sensors. Kengeri remains a separate fallback. The validator reads the published INP as the hydraulic input and cross-checks it against the cached network, reference demand calculations and published spatial tables. It solves WNTR and EPANET independently of the cached result datasets. Both solvers inherit the same conceptual network, which limits the comparison to numerical and export consistency.

| Parameter | Basis and validation |
|---|---|
| Pipe route and length | The map shows simplified OSM road corridors. Hydraulic pipe lengths use unsimplified OSM road distances. INP endpoints and lengths are checked against the geometry cache and `pipes.csv`. The 60 m source feed lengths are assumed. |
| Elevation | At the 45 representative junctions, the cache samples the nearest pixel of zoom-11 Terrarium terrain tiles and rounds to metres. The INP elevations match the cache. Actual buried pipe inverts or service connection elevations would require a survey. [Published geography metadata](../output/citywide-200ccc4e9834/geography.json) |
| Source head | Nine assumed heads, each 32 m above the highest junction in its zone. Each feed is check-valved. Heads do not recreate measured SCADA levels, pumps, pressure reducing valves or actual supply schedules. |
| Diameter | 125 mm local, 100 mm local loops, 160 mm feeds and 35 mm inter-zone connections. All are modeling assumptions. |
| Roughness | Hazen–Williams C=130 throughout. Material, age and roughness are unavailable at pipe level. |
| Velocity | Calculated as absolute flow divided by pipe area. The report shows the range, counts below 0.3 m/s as a diagnostic, and maximum inter-zone velocity by tested diameter. These readings do not establish flushing or design compliance. |
| Local allocation | Assumed 1,200 people per zone and 10,800 total, 0.1271% of the 8.5-million served-population reference. Domestic demand uses 65 L/person/day. Per zone that is 78,000 L/day domestic, 17,521.54 L/day non-domestic and 2,836.86 L/day industrial under the source category ratios. Citywide normal base demand is 10.245667 L/s. Each zone allocates the domestic category equally, non-domestic in weights 3:2:0:1:0, and industrial in weights 0:0:2:0:1 across J0–J4. |
| Pressure-dependent demand | Zero delivery at or below 0 m, full delivery at 16 m and square-root interpolation between. The existing 12 m service-crossing rule is separately applied to impacts. |
| Physical leakage | WNTR discharge is pressure dependent. The assumed orifice areas for 88/90/138/410 L/h are 1.344/1.374/2.107/6.260 × 10⁻⁶ m², based on discharge coefficient 0.75 and reference pressure 30 m. Source-table head at each historical measurement is unknown. |
| Time and storage | Five-minute steps, 12 volumes over a 60-minute window, and a terminal snapshot at minute 60. Healthy tank refill is represented as additional demand decaying over five steps. The model has no finite-volume tank, inlet schedule, transients or water hammer. |
| Noise | Independent additive Gaussian noise of 0.08 m for pressure and 0.06 L/s for flow, as in the replay model. The 3σ single-channel screen is descriptive. Correlated noise, calibrated instrumentation and field variability remain untested. |
| Water loss and cost | Integrate solved leak L/s × 300 seconds per interval. Costs use litres ÷ 1,000 × 28 INR/kL. Hour/day projections assume the scoring-window average rate continues under uninterrupted supply. Reservoir-feed residuals can arise from redistribution or consumption. |

## Eleven 35 mm inter-zone links

The links are deliberately restrictive hydraulic connections between separately supplied representative zones. Their size limits high-head reservoirs from dominating adjacent zones while allowing transfer and a connected pressure response. The 35 mm size falls below the 100 mm lower end in the supplied citywide pipe-range table. This is an abstraction, and the project has no evidence for actual pipes of this diameter connecting the modeled zones. [INTERZONE_SENSITIVITY.csv](INTERZONE_SENSITIVITY.csv) records 25, 35, 50 and 65 mm runs with the exact same demand and source configuration. The production model remains at 35 mm.

## High healthy pressure

About 85 m is about 8.34 bar at density 1,000 kg/m³ and standard gravity. The absolute reservoir heads include each zone's high ground plus a fixed 32 m. At lower sites, gravity and head transmitted through the 35 mm ties can produce much larger local pressure heads. The peak hydraulic grade and its location are in [validation_summary.json](validation_summary.json). The existing model envelope of 12–85 m is a numerical acceptance range. Field plausibility at this pressure requires verified operating source heads, topographic and pipe elevations, pressure zoning, PRV settings and pressure measurements. The JICA design table gives 12 m minimum residual pressure and a 3–5 m criterion for pressure differences within a zone or system for its design scope. [JICA Bengaluru Water Supply and Sewerage Project Part 2](https://openjicareport.jica.go.jp/pdf/12300356_02.pdf#page=172)

## Measurements needed for calibration

Obtain as-built pipe and valve GIS including diameters, material, age and inverts, distribution reservoir levels and pump operation, DMA and PRV boundaries and settings, actual supply cycles, timed metered use by customer category, calibrated pressure and flow logger data, known leak/repair records and current production costs. The hydraulic results characterize the simulated network.
