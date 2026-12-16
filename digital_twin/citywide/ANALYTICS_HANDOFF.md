# Citywide analytics handoff

Use the [citywide manifest](../output/citywide-200ccc4e9834/manifest.json) with the tables and replay from the same bundle. The generator exports absolute solver pressure head at every modeled junction, including uninstrumented junctions. The schemas match the Kengeri head tables and the citywide candidate IDs match `pressure_signatures.csv`.

| Public file | Columns | Unique key | Expected data rows |
|---|---|---|---:|
| [`healthy_node_heads.csv`](../output/citywide-200ccc4e9834/healthy_node_heads.csv) | `step,node_id,pressure_head_m` | `(step, node_id)` | 585 |
| [`candidate_node_heads.csv`](../output/citywide-200ccc4e9834/candidate_node_heads.csv) | `candidate_id,step,node_id,pressure_head_m` | `(candidate_id, step, node_id)` | 42,120 |

The grid covers 45 junctions, 72 candidates and steps 0–12. Each step is five supply minutes apart. Step 12 is the terminal snapshot at minute 60, so volume intervals can start only at steps 0–11. Both head tables use metres of pressure head and six decimal places of precision. The pressure signature at a gauge is healthy head minus candidate head at its junction and step. The flow signature uses candidate flow minus healthy flow in L/s.

## Affected junctions

1. Select the candidate from the detector's public localization result. Join its head rows to healthy head rows by `step,node_id` for the detector's flagged interval starts.
2. Count a junction when its healthy head is at least 12 m and its selected candidate head is below 12 m. Take the union of junction IDs over valid steps. If a flagged interval has incomplete or non-finite heads, record a pressure gap.
3. Keep physical leak loss and excess feeder volume distinct. The node-head tables establish the modeled pressure crossing. Use flow data for volume calculations.

The public-table verification compared this rule with `digital_twin.impact.calculate_impact`. All 72 candidates stayed above the service threshold during scoring steps 4–9. A separate regression fixture exercises a threshold crossing in the input heads, equality at 12 m, a junction already under 12 m and deduplication over steps.

## Sensor noise and small leaks

| Channel | Gaussian mean | Standard deviation | Basis |
|---|---:|---:|---|
| Feeder flow | 0 L/s | 0.06 L/s | Assumed simulation input |
| Junction pressure head | 0 m | 0.08 m | Assumed simulation input |

Seeded replay adds an independent Gaussian draw per channel and step. Flow is clipped at zero after the draw. Missing values are represented as `null`. The head CSVs contain the solved hydraulic states before observation noise. The standard deviations come from the simulator configuration and have no field calibration.

A 3σ single-channel comparison is 0.18 L/s for flow and 0.24 m for pressure head. In the public Phase 2 sensitivity audit, 71 of 72 candidates fell below 3σ at every sensor during the scoring window. Small leaks can therefore resemble ordinary replay variation even when the model computes positive physical discharge. The regression checks retain both noise scales. [Phase 2 detectability table](../validation/SIGNATURE_DETECTABILITY.csv)

## Private evaluation

The independent Phase 2 ground truth was checked privately for all 13 runs. Its schema includes `run`, `is_leak`, `actual_zone`, `actual_junction`, `leak_onset_step`, `leak_stop_step_exclusive` and `solver_leak_volume_l`. The event window in elapsed seconds is `[leak_onset_step × 300, leak_stop_step_exclusive × 300)`. Non-leak runs have no leak window and zero physical loss. The evaluator joins by opaque run ID only after detector predictions are frozen. Give the detector and frontend only the public sensor replay. Keep the evaluator CSV and seeds in the permanent private directory outside the repository. [Evaluator guide](../validation/EVALUATOR_GUIDE.md)

A separate offline WNTR re-solve reproduced the saved ground-truth results and all 169 public sensor-only records. The evaluator inputs were mounted read-only, and only aggregate verification results were reported.

## Regenerate and verify

Use the [offline citywide command](README.md#run-the-offline-model) with the OSMnx-enabled `jaldrishti-twin:citywide` image and an evaluator destination outside the repository. It writes both head tables from the same solver snapshots used for the baseline and candidate signatures. To validate the published bundle from the repository root in that environment, run:

```shell
python -m unittest discover -s digital_twin/tests/citywide -v
```

The archived bundle's added tables were backfilled with the [EPANET 2.2 JavaScript toolkit](https://www.npmjs.com/package/epanet-js) using the published INP, the 72 public candidate openings and the pressure-dependent emitter equation. The bundle manifest records the export engine. The maximum difference between the backfilled gauge residuals and the published WNTR signatures was **0.000090 m** across 936 signature rows. New citywide runs export their WNTR heads directly.

A fresh WNTR 1.5.0 solve reproduced all 936 published signatures at export precision. The archived tables differed from the fresh WNTR results by at most 0.000012 m for healthy heads and 0.000257 m for candidate heads. All 42,705 archived rows agreed with WNTR on which side of the 12 m service threshold they fell. The separate native EPANET 2.2 baseline comparison passed all 117 citywide zone-step checks, with a maximum junction-head difference of 0.000045 m and a maximum link-flow difference of 0.000954 L/s.

The complete regression run used the existing `linux/amd64` citywide Docker image. It passed 19 Kengeri tests, 8 citywide tests and 9 Phase 2 tests. The Node-dependent map fixture was skipped in Docker and passed separately on Windows, for 37 passing tests across the two environments.
