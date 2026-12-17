# Darcy–Weisbach validation

This supplement compares pipe friction laws on the public Bengaluru citywide prototype, bundle `citywide-200ccc4e9834`. All 65 pipes and 45 junctions are included at 13 five-minute report times from 0 to 3,600 seconds. The scenarios are healthy, a sustained minor service leak and a sustained major leak. Both leaks use the original scientific audit's location, BLR-E-J4. The local reference rates of 88 and 410 L/h give simulated openings of `1.343640064 × 10⁻⁶` and `6.260141208 × 10⁻⁶ m²` at an assumed 30 m head and a discharge coefficient of 0.75. They are representative simulations at one location. The pipes, roughness, pressure and discharge are modelled quantities. [Local reference table](../../data/Bengaluru_Water.csv) · [Dataset provenance](../DATASET_PROVENANCE.md)

## Physical and numerical method

1. **Reynolds number and regime.** From each signed solver flow `Q` in m³/s and internal diameter `D` in m, calculate speed `v = 4|Q|/(πD²)` in m/s and `Re = vD/ν`. The INP specifies relative viscosity 1. EPANET's reference `ν = 1.1 × 10⁻⁵ ft²/s = 1.02193344 × 10⁻⁶ m²/s` approximates water at 20 °C. The audit uses laminar for `Re < 2,000`, transitional for `2,000 ≤ Re < 4,000` and turbulent for `Re ≥ 4,000`. At exactly zero flow the loss is zero and the friction factor is undefined. The fluid temperature is assumed. The previous audit used a rounded viscosity of `10⁻⁶ m²/s` and WNTR healthy flows, so its regime counts can differ. [EPA network model §3.1](https://usepa.github.io/EPANET2.2/3_network_model.html#pipes) · [EPA viscosity and hydraulic options](https://usepa.github.io/EPANET2.2/8_analyzing_network.html#setting-analysis-options) · [EPA original viscosity convention](https://nepis.epa.gov/Exe/ZyPURL.cgi?Dockey=3000349Y.TXT)
2. **Independent Darcy–Weisbach loss.** Calculate the dimensionless Darcy friction factor `f = 64/Re` in laminar flow. In turbulent flow use Swamee–Jain, `f = 0.25/[log₁₀(ε/(3.7D) + 5.74/Re⁰·⁹)]²`, with absolute roughness `ε` in m. In transition use the Dunlop cubic expressed as a cubic Hermite interpolation of the friction factors and their slopes at 2,000 and 4,000. Then `ΔH = sign(Q) × (fL/D + K)v²/(2g)`, where `L` is pipe length in m, `K` is the dimensionless minor-loss coefficient and `g = 9.81456 m/s²` matches EPANET's pipe-resistance convention of 32.2 ft/s². This signed head difference is measured along the INP link orientation. [EPA algorithms §12.1](https://usepa.github.io/EPANET2.2/12_analysis_algorithms.html#pipe-resistance-coefficent) · [EPA EPANET 2.2 pipe resistance implementation](https://github.com/USEPA/EPANET2.2/blob/master/SRC_engines/src/solver/hydcoeffs.c)
3. **Independent Hazen–Williams loss.** With the INP's dimensionless `C = 130`, use `ΔH = sign(Q) × [10.67 L |Q|^1.852/(C^1.852 D^4.871) + K v²/(2g)]` in SI. Compute both laws at the H–W flow to isolate the friction-law and roughness effect for a fixed flow. Also solve the whole network again with D–W and compare each formula at its own flow against the corresponding solver's upstream-minus-downstream hydraulic head. Pressures are gauge head in metres and supply is net reservoir outflow in L/s. The headloss formulas describe full-pipe steady flow. They omit transients and depend on assumed geometry and condition. [EPA network model §§3.1 and 3.3](https://usepa.github.io/EPANET2.2/3_network_model.html)
4. **Emitter and volume.** The EPANET withdrawal at BLR-E-J4 includes service demand plus emitter discharge. In all leak simulations the audit requires sufficient pressure for full service before subtracting the known patterned service demand. The independent check uses `Qₑ = C_d A√(2gh)` against the inferred discharge, with opening area `A` in m², gauge head `h` in m and the existing leak calibration's `g = 9.80665 m/s²`. One-hour volume in litres is the sum of leak discharge in L/s times 300 s for steps 0–11. The report at 3,600 s closes the time series. Net inlet flow can also reflect service withdrawal and is reported independently. [EPA emitter model](https://usepa.github.io/EPANET2.2/12_analysis_algorithms.html#emitters) · [Existing scientific formulas](MATHEMATICAL_FORMULAS.md)
5. **Comparable solves.** WNTR loads the public INP and calls EPANET 2.2 for both friction equations. Each run gets a fresh model. Both equations use the same in-memory diagnostic settings, `ACCURACY = 1e-5` and `FLOWCHANGE = 1e-5 L/s`. The published INP retains `ACCURACY 0.001` and its unset `FLOWCHANGE`. Topology, internal diameters, lengths, elevations, source heads, demand patterns, pressure-dependent demand settings and leak calibration stay fixed. Solver convergence and the existing 0.002 L/s mass-balance limit are checked for each run and step. [EPA convergence options](https://usepa.github.io/EPANET2.2/8_analyzing_network.html#setting-analysis-options)

### Roughness assumptions

Each D–W trial assigns one published **new-pipe** roughness to every pipe as a sensitivity bracket. The three alternatives come from EPA Table 3.2. A unit from the table, 10⁻³ ft, is 0.3048 mm. The EPANET metric INP convention uses millimetres for D–W roughness. The WNTR network object and independent equations use metres. WNTR warns that switching the friction equation leaves the old roughness values in place. The audit explicitly replaces all 65 of them before each D–W solve.

| Assumption | EPA value (10⁻³ ft) | ε (mm) | ε (m) |
| --- | ---: | ---: | ---: |
| Plastic | 0.005 | 0.001524 | 0.000001524 |
| Steel | 0.15 | 0.04572 | 0.00004572 |
| Cast iron | 0.85 | 0.25908 | 0.00025908 |

Pipe material, age and condition are unknown. These uniform alternatives are hypothetical and have no one-to-one conversion from `C = 130`. Deposits, corrosion and ageing can change the effective roughness and internal diameter. [EPA Table 3.2](https://usepa.github.io/EPANET2.2/3_network_model.html#pipes) · [EPA metric and US units](https://usepa.github.io/EPANET2.2/back_matter.html#units-of-measurement)

## Results

### Flow regimes

| Case | H–W laminar | H–W transitional | H–W turbulent | D–W laminar | D–W transitional range | D–W turbulent range |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Healthy | 248 | 376 | 221 | 247 | 377–385 | 213–221 |
| Minor service leak | 240 | 384 | 221 | 239 | 385–393 | 213–221 |
| Major leak | 240 | 384 | 221 | 239 | 385–393 | 213–221 |

Each equation or material has 845 pipe-step observations per scenario. In every H–W case **624 of 845 observations (73.8%)** had `Re < 4,000`. The corresponding D–W range is 624–632 of 845. In the healthy H–W run, all 585 local and local-loop observations were below 4,000. All 117 reservoir feed observations were turbulent. All pipes were open at every reported step. From all 12 solves, Re ranged from about 1.17 to 19,741. The lowest values are near-stagnant flow. The D–W transition calculation matches the EPANET 2.2 implementation. The manual prints the opposite sign on the transition coefficient's correction term, so the test uses the expanded polynomial from the solver source. [EPA transition equations](https://usepa.github.io/EPANET2.2/12_analysis_algorithms.html#pipe-resistance-coefficent) · [EPA solver source](https://github.com/USEPA/EPANET2.2/blob/master/SRC_engines/src/solver/hydcoeffs.c)

![Laminar, transitional and turbulent pipe-step counts by scenario and friction model](darcy_reynolds_regimes.png)

### Head loss, pressure, flow and physical leakage

| D–W roughness | Junction-pressure difference median / max absolute (m) | Signed pipe-flow difference median / max absolute (L/s) | Largest absolute difference in calculated loss at fixed H–W flow (m) |
| --- | ---: | ---: | ---: |
| Plastic | 0.00335 / 0.00737 | 0.00487 / 0.03988 | 8.342 |
| Steel | 0.00335 / 0.00722 | 0.00324 / 0.02329 | 3.260 |
| Cast iron | 0.00313 / 0.00670 | 0.00571 / 0.08792 | 15.542 |

The largest fixed-flow differences occurred on the simulated 35 mm inter-zone pipe BLR-P048 at minute 25 in the healthy case. At the H–W flow, H–W predicted 74.017 m of loss and D–W predicted 65.675 m for plastic, 70.757 m for steel and 89.559 m for cast iron. When the network was solved again, flow redistributed and the solver head difference across that link stayed near 73.995 m for all three materials. Across all links, the largest re-solved change in pipe head loss was **0.00708 m**. This is consistent with the prototype's fixed-head boundaries and very small supply-feed losses constraining node heads while allowing flow redistribution.

Across all cases, junction gauge heads were **31.943–84.983 m** for H–W and **31.937–84.986 m** for D–W. All remained above the model's 12 m service screening threshold and 16 m full-demand setting, and below its 85 m healthy screening ceiling. These are project settings and simulated outcomes. This comparison does not resolve the earlier concern about high absolute pressures. The largest signed-flow change was at BLR-CTR-FEED, **2.04077 → 1.95285 L/s** with cast iron in the healthy case. There were 36 local-loop pipe-step pairs with opposite flow directions between the two solves. The largest net supply difference was **0.00001071 L/s** across all scenarios and materials.

| Case | H–W one-hour loss (L) | D–W plastic (L) | D–W steel (L) | D–W cast iron (L) |
| --- | ---: | ---: | ---: | ---: |
| Minor service leak | 90.905 | 90.914 | 90.914 | 90.913 |
| Major leak | 423.221 | 423.242 | 423.240 | 423.230 |

The table gives the litres lost over the simulated hour. The minor leak volume changed by +0.00787 to +0.00840 L and the major by +0.00914 to +0.02111 L. The largest instantaneous emitter difference was **0.00001118 L/s**, about 0.00951% at that step. It is comparable in magnitude to the largest emitter formula residual of 0.00001492 L/s, so the small differences do not establish a precise ordering of the roughness alternatives. The pressure differences are also below the project's assumed 0.08 m sensor noise standard deviation. The maximum feeder change exceeds the assumed 0.06 L/s flow noise standard deviation. These comparisons concern model sensitivity and do not measure detection accuracy.

![Pressure, signed pipe-flow and one-hour leakage differences after the network is re-solved](darcy_model_differences.png)

### Acceptance and prototype use

All 12 EPANET runs converged at all 13 reports, with 7,332 continuity checks passing. The largest balance residual was **6.11 × 10⁻⁷ L/s** against the existing **0.002 L/s** tolerance. All **7,605 paired pipe-loss rows** and **78 paired emitter-discharge rows** passed. H–W equations were evaluated at 2,535 distinct pipe-steps and 26 distinct emitter-steps, then repeated against each material. The pipe-loss criterion was `|solver − formula| ≤ max(0.0004 m, 0.5% of |formula|)` to accommodate solver head output precision and the rounded H–W coefficient. The emitter criterion was `max(0.00005 L/s, 0.1% of |formula|)`, inherited from the scientific audit. The largest raw pipe-loss formula errors were **0.02284 m** for H–W and **0.000813 m** for D–W, both within their applicable relative limits. The remaining CSV rows quantify differences without a pass threshold. An independent reload verified unique coverage, the Reynolds formula and regime, the signed deltas and the 12-step volume integration.

Hazen–Williams remains usable for replay and coarse pressure demonstrations in this particular synthetic prototype. EPA identifies it as an empirical turbulent-water equation. Here most simulated operating points are laminar or transitional, and similarly small pressure changes coexist with appreciable flow redistribution at some links. Use Darcy–Weisbach for low-flow physical interpretation and test it before relying on flow direction, local flow signatures or small residuals. The next calibration inputs are surveyed diameters and pipe materials, condition or roughness estimates, water temperature and synchronized field flow and head at different operating loads. The comparisons cover one leak junction, two steady opening sizes and one hour under fixed boundary heads. They give no field estimate of the error for actual Bengaluru infrastructure. [EPA applicability of the friction equations](https://usepa.github.io/EPANET2.2/3_network_model.html#pipes)

## Existing EPANET numerical findings

The two original failing rows remain in [hydraulic_comparison.csv](hydraulic_comparison.csv). The separate tighter diagnostics used the same acceptance limits as the originals. [Scientific audit](SCIENTIFIC_VALIDATION.md#epanet-convergence-diagnostics)

| Check | Default expected / actual (L/s) | Default absolute error (L/s) | Tighter expected / actual (L/s) | Tighter absolute error (L/s) | Limit (L/s) | Outcome |
| --- | --- | ---: | --- | ---: | ---: | --- |
| Minor service emitter at BLR-E-J4, minute 0 | 0.02523195 / 0.02659354 | 0.00136159 | 0.02523204 / 0.02524690 | 0.00001487 | 0.00005 | Fail → pass |
| Pressure-dependent demand fixture at 0 m gauge head, with 1 L/s requested | 0 / 0.00781080 | 0.00781080 | 0 / 0.00000762 | 0.00000762 | 0.004 | Fail → pass |

The original minor-emitter error was 5.40%, and the tighter diagnostic reduced it to 0.059%. The fixture's tighter gauge head was about `3.05 × 10⁻⁷ m`. These findings are consistent with sensitivity to solver stopping criteria near a small flow or the pressure-dependent demand boundary. For the citywide emitter check, the small quantity of interest is also a difference between total withdrawal and the much larger known service demand. The diagnostics provide a reason to scrutinise startup and near-zero readings, without changing the published settings or passing the two original checks by adjusting their limits. [EPA solver stopping criteria](https://usepa.github.io/EPANET2.2/8_analyzing_network.html#setting-analysis-options)

## Outputs and reproduction

- [Reynolds data](reynolds_analysis.csv) has one row per case, equation or material, time and pipe. Flow is signed in the declared link orientation. Speed is nonnegative and the `open` field records EPANET link status.
- [Friction model comparison](friction_model_comparison.csv) reports signed D–W minus H–W differences for pipe flows, pipe losses, pressure heads, supply and leak discharge or volume. Percentage differences use the absolute H–W denominator and are blank at zero. Formula rows carry the expected values, absolute and relative errors, tolerances, and status. `COMPARISON` denotes a model difference without a target. Closed pipes have no open-pipe formula check in that solver.
- [Audit runner](darcy_weisbach.py) implements the calculations and in-memory solves. [Figure generator](darcy_figures.py) reads the same calculated rows. [Formula tests](test_darcy_weisbach.py) cover regime boundaries, the laminar limit, the independent transition polynomial and unit conversions.

Run from the repository root using the existing image. The checkout is read-only and the output folder is ignored by Git.

```powershell
$repo = (Get-Location).Path
$out = (New-Item -ItemType Directory -Force digital_twin/.runtime/darcy-weisbach-validation).FullName
docker run --rm --pull never --platform linux/amd64 --network none -e OPENBLAS_NUM_THREADS=1 -e OMP_NUM_THREADS=1 --mount "type=bind,source=$repo,target=/workspace,readonly" --mount "type=bind,source=$out,target=/audit" -w /workspace jaldrishti-twin:citywide python -u -B -m digital_twin.validation.scientific.darcy_weisbach --output /audit
```

To run the formula tests in the same container, use `python -B -m unittest digital_twin.validation.scientific.test_darcy_weisbach` in place of the audit command. All four passed. The existing digital-twin and validation suites passed 36 tests in Docker. Docker skipped the existing geometry test because its image lacks Node. That test passed separately on Windows with Node and the existing virtual environment.
