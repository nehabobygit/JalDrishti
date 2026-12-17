# JalDrishti scientific and mathematical validation

This audit tests the published representative Bengaluru model and the Kengeri fallback. It uses the archived INP files, public leak profiles and public pressure signatures. The validation changes no model inputs, private scenarios, frozen predictions, thresholds or frontend code.

## Work already completed

[Phase 2](../PHASE_2_VALIDATION_REPORT.md) documented the 126-record provenance audit, geometry and demand reconciliation, 24 unit-conversion checks, 117 healthy WNTR–EPANET zone-step comparisons, aggregate mass-balance maxima, 936 pressure-signature checks, 342 public impact checks, 54 scenario-zone checks, the 35 mm inter-zone sensitivity sweep and the 13 independent blind runs. The existing [signature sensitivity results](../SIGNATURE_DETECTABILITY.csv) also measured peak signal in assumed sensor standard deviations.

This audit records expected and actual values at every junction and timestep, computes an independent network boundary balance, checks signed pipe energy loss from representative inputs, and checks leak discharge against an explicit orifice formula. It exercises partial and zero delivery in a controlled fixture, compares both solvers with a published EPA tutorial network, and adds sensitivity to local diameter, roughness, demand, reservoir head, opening area and observation noise. It reuses the previously validated public signature library for the noise analysis and leaves blind evaluation outside the calculation.

## Hydraulic results at the published solver settings

The full run recorded **16,622 passes and two failures** among the **16,624 hydraulic comparisons**. The two failures occur at the original EPANET settings. Both were retained in the CSV. All four additional convergence diagnostics passed under tighter settings, with the same acceptance limits.

| Check | Result |
|---|---|
| Junction and total mass balance | All 3,822 junction balances passed across both engines. Bengaluru cases cover all 45 junctions for 13 steps in each of three cases: healthy, minor and major leak. Kengeri adds all 12 junctions for 13 healthy steps. All 104 whole-network balances and 104 independent reservoir boundary checks passed. The largest imbalance was 0.0000003493 L/s against the inherited 0.002 L/s numerical tolerance. |
| Pressure plus elevation | All 3,510 checks passed. The largest difference between hydraulic head and elevation plus gauge head was 0.0000611 m. Healthy WNTR gauge heads ranged from 31.965 to 84.983 m. |
| Continuity between flow and velocity | All 5,070 comparisons passed. The maximum discrepancy was 0.00000209 m/s. Healthy velocity ranged from 0.00062 to 0.378 m/s. |
| Hazen–Williams friction | All 312 comparisons passed across the feeder, local, loop and inter-zone pipes. The largest absolute difference was 0.01419 m on a drop of about 46 m. The row-level criterion is the larger of 0.0002 m or 0.5% of the manual result. |
| Theoretical leak discharge | 51 of 52 checks passed. For the reference minor case at Bengaluru's BLR-E-J4 at minute zero, WNTR gave 0.02523636 L/s against 0.02523205 L/s. EPANET gave 0.02659354 L/s against 0.02523195 L/s, a 5.40% error and a failed check. The other 12 minor-case EPANET steps passed. |
| Pressure-dependent demand | All 3,484 directly comparable city results passed. In the one-node fixture, the two engines correctly produced approximately 0.5000 L/s at 4 m and 0.8660 L/s at 12 m from a 1 L/s request. EPANET's result at exactly 0 m target gauge head was 0.007811 L/s against an analytical zero and a 0.004 L/s tolerance. This is the second failed check. |

For a worked friction example, BLR-P055 uses a 6,725.94 m length, 35 mm diameter, C = 130 and zero minor-loss coefficient. The signed WNTR flow is −0.363545831 L/s, or −0.000363545831 m³/s. Substituting these values into the SI Hazen–Williams equation gives −46.01447 m. The two WNTR endpoint heads give −46.00084 m, an error of 0.01364 m. Using EPANET's signed flow of −0.363547981 L/s gives −46.01498 m versus the solver's −46.00085 m. Negative indicates reverse flow against the INP orientation.

With an assumed water kinematic viscosity of 10⁻⁶ m²/s, 240 of the 845 healthy pipe-step points had Re below 2,000 and another 384 fell between 2,000 and 4,000. This identifies a physical modelling limitation even where the Hazen–Williams equation checks pass numerically. [EPA friction model scope](ENGINEERING_REFERENCES.md#hydraulic-methods)

### EPANET convergence diagnostics

The published city INP sets `ACCURACY 0.001` and leaves `FLOWCHANGE` unset. In separate diagnostic solves, `ACCURACY 0.00001` and `FLOWCHANGE 0.00001 L/s` reduced the minute-zero minor-leak discharge error from 0.00136159 L/s to 0.00001487 L/s. At the 0 m fixture target, the reported delivery fell from 0.00781080 L/s to 0.00000762 L/s, and the head remained within 0.000001 m of zero. The diagnostic fixture uses LPS input units to express the flow-change limit consistently. These changes in the results are consistent with solver stopping sensitivity for very small flows and the near-zero demand boundary. Keep these cases as regression probes and evaluate tighter solver criteria before using startup or near-zero readings quantitatively. The default comparisons remain failed. [EPA convergence options](https://usepa.github.io/EPANET2.2/8_analyzing_network.html)

![Pipe energy balance and pressure-dependent demand checks](hydraulic_equations.png)

## Published benchmark

Both solvers passed all 63 numerical comparisons against the EPA's EPANET 2.2 Quick Start tutorial network, for 126 passes. The largest discrepancy in gauge head was 0.00331 m for WNTR and 0.00332 m for EPANET. The largest EPANET flow difference was 0.000277 L/s, and the largest pipe unit-head-loss difference was 0.00476 m/km. These differences fit the source report's two-decimal print resolution after unit conversion. The comparisons cover reported demand, heads, flow, velocity and head loss. [Pinned input and output](ENGINEERING_REFERENCES.md#published-benchmark-fixture)

## Sensitivity and small-leak detectability

The 30 hydraulic perturbations converged, and all 90 numerical checks on those cases passed. The table shows the WNTR results at minute zero. Each case varies one factor.

| Factor | Tested range | Observed response |
|---|---|---|
| Local pipe diameter | 100, 125, 150 mm | Minimum gauge head rose from 31.907 to 31.982 m. |
| Hazen–Williams roughness C | 100, 130, 150 | Minimum gauge head rose from 31.944 to 31.973 m. |
| Requested demand | 0.75×, 1×, 1.25× | Net supply rose from 10.758 to 17.930 L/s with full delivery. |
| All reservoir heads | −10, 0, +10 m | Minimum head ranged from 21.965 to 41.965 m. Peak head reached 94.970 m with the +10 m source-head change, above the existing model's 85 m healthy screening envelope. |
| Reference leak opening area | 0.5×, 1×, 2× the major opening | Physical discharge increased from 0.05878 to 0.23495 L/s. |

At the project's assumed noise of 0.06 L/s for flow and 0.08 m for pressure, the median theoretical minor-leak detection probability was 0.59% for the strongest single feeder sample and 0.14% for the strongest single pressure sample. For one prespecified six-step local signature test, the median was 3.42% with flow and 3.43% with flow and pressure. Halving the assumed noise raised the combined-window median to 26.03%, and doubling it reduced the median to 0.80%. The fixed-test false alarm probability was 0.135% analytically and 0.120% in the simulation. All 867 analytical-versus-Monte-Carlo comparisons passed. These probabilities assume known leak templates, an exact healthy baseline and independent Gaussian errors. They describe an idealised sensitivity experiment. Phase 6 scored the actual frozen detector separately.

![Hydraulic sensitivity and minor-leak noise response](sensitivity_response.png)

## Model assumptions to revisit

| Present assumption | Correction to evaluate |
|---|---|
| Representative road routing, terrain-derived ground heights and assumed pipe sizes | Replace with surveyed pipe connectivity, internal diameters, elevations and customer ferrule locations. Use zone and service-level GIS before interpreting pressure on a specific street. |
| Fixed reservoir heads, check-valved feeds, small inter-zone pipes and refill as an extra demand | Use measured reservoir levels and supply schedules. Model actual pumps, PRVs, storage and inter-zone controls. Check pressure classes and transients separately with the applicable utility criteria. |
| Single Hazen–Williams C = 130 | Obtain pipe material and age data and calibrate friction against field flow and pressure. Compare Darcy–Weisbach in EPANET for the low-Reynolds operating points. |
| Synthetic local population and domestic 65 L/person/day proxy | Calibrate district and customer-category demand with seasonally aligned meter data, including peak and intermittent periods. Test the applicable CPHEEO customer-connection pressures separately from JalDrishti's 12 m trigger. |
| Fixed opening, `C_d = 0.75` and atmospheric discharge | Use paired pressure and measured leak-rate observations, and assess orifice deformation or backpressure where the asset type warrants it. |
| Independent Gaussian flow and pressure deviations with no drift | Derive channel-specific noise, correlation, rounding, outages and drift from synchronized instruments across normal operations. Test detection against demand shifts and multiplicity before interpreting a fixed-template power calculation as detector performance. |

Engineering sources and distinctions are in [ENGINEERING_REFERENCES.md](ENGINEERING_REFERENCES.md).

## Evidence and reproduction

- [Mathematical formulas, variables, units and tolerances](MATHEMATICAL_FORMULAS.md)
- [Engineering references and their applicability](ENGINEERING_REFERENCES.md)
- [Hydraulic comparisons by engine, asset and time](hydraulic_comparison.csv)
- [Sensitivity checks with expected and observed responses](sensitivity_analysis.csv)

Run from the repository root using the existing citywide Docker image. The checkout is mounted read-only. The separate output mount receives the generated tables and figures.

```powershell
$repo = (Get-Location).Path
$out = (New-Item -ItemType Directory -Force digital_twin/.runtime/scientific-validation).FullName
docker run --rm --pull never --platform linux/amd64 --network none -e OPENBLAS_NUM_THREADS=1 -e OMP_NUM_THREADS=1 --mount "type=bind,source=$repo,target=/workspace,readonly" --mount "type=bind,source=$out,target=/audit" jaldrishti-twin:citywide python -B -m digital_twin.validation.scientific --output /audit
```

The current audit writes all files and returns exit code 1 because two default-setting comparisons exceed tolerance. A zero exit status requires every comparison to pass.
