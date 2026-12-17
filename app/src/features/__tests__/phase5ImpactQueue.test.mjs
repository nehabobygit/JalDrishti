import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  analyzeTelemetryRun,
  computeIncidentPriorityQueue,
  integrateWaterLoss,
} from '../analyticsEngine.js'
import { normalizeAnalysis } from '../analysis.js'
import { estimateFinancialImpactInr, referenceData } from '../referenceData.js'
import {
  buildDigitalTwinContext,
  computeAmbiguousImpactRange,
  computeHydraulicImpact,
} from '../digitalTwinAdapter.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '../../../..')

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8')
}

const ZONES = ['CTR', 'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']

function makeBaseline(steps = 13, flowPerZone = 1.2, pressure = 45.0) {
  return Array.from({ length: steps }, (_, step) => {
    const sensors = {}
    for (const z of ZONES) {
      sensors[`BLR-${z}-Q0`] = flowPerZone
      sensors[`BLR-${z}-P1`] = pressure
      sensors[`BLR-${z}-P2`] = pressure - 0.5
      sensors[`BLR-${z}-P3`] = pressure - 1.0
    }
    return { run: 'synthetic-healthy', step, sensors }
  })
}

test('Phase 5 mathematical fixtures A-D & G negative residuals: water loss integration & cost', () => {
  // A. Constant excess flow: 0.15 L/s for 1800 seconds (6 x 300s intervals) = 270 L -> 7.56 INR at 28 INR/kL
  const sixSteps = [0, 1, 2, 3, 4, 5]
  const resA = integrateWaterLoss({
    steps: sixSteps,
    residualByStep: new Map(sixSteps.map(s => [s, 0.15])),
    intervalSeconds: 300,
  })
  assert.equal(resA.lossLitres, 270)
  assert.equal(resA.validFlowIntervals, 6)
  assert.equal(resA.observedDurationSec, 1800)
  const costA = estimateFinancialImpactInr(resA.rawLossLitres, referenceData)
  assert.equal(referenceData.bwssb.avgCostPerKlInr, 28)
  assert.equal(Number(costA.costInr.toFixed(2)), 7.56)

  // Missing or invalid tariff returns null cleanly
  assert.equal(estimateFinancialImpactInr(270, { bwssb: { avgCostPerKlInr: null } }), null)

  // B. Five-minute interval: 0.1 L/s for 300 seconds = 30 L
  const resB = integrateWaterLoss({
    steps: [4],
    residualByStep: new Map([[4, 0.1]]),
    intervalSeconds: 300,
  })
  assert.equal(resB.lossLitres, 30)

  // C. Terminal snapshot: 13 snapshots (0..12) spaced 300s apart -> 12 completed intervals = 3600 L, not 3900 L
  const steps13 = Array.from({ length: 13 }, (_, i) => i)
  const resC = integrateWaterLoss({
    steps: steps13,
    residualByStep: new Map(steps13.map(s => [s, 1.0])),
    intervalSeconds: 300,
    terminalStep: 12,
  })
  assert.equal(resC.validFlowIntervals, 12)
  assert.equal(resC.lossLitres, 3600)
  assert.notEqual(resC.lossLitres, 3900)

  // D. Two-second ESP32 interval: 0.5 L/s for 2 seconds = 1 L
  const resD = integrateWaterLoss({
    steps: [5],
    residualByStep: new Map([[5, 0.5]]),
    intervalSeconds: 2,
  })
  assert.equal(resD.lossLitres, 1)

  // G (flow) + negative residuals: null steps skipped without interpolation; negative residuals clamped at 0
  const resGapsNeg = integrateWaterLoss({
    steps: [2, 3, 5, 6], // step 4 omitted, step 3 null, step 5 negative (-0.4), step 6 +0.2
    residualByStep: new Map([
      [2, 0.2],
      [3, null],
      [5, -0.4],
      [6, 0.2],
    ]),
    intervalSeconds: 300,
  })
  assert.equal(resGapsNeg.lossLitres, 120) // (0.2 + 0.2) * 300 = 120 L
  assert.equal(resGapsNeg.validFlowIntervals, 3) // steps 2, 5, 6 valid; 3 null & 4 missing
  assert.deepEqual(resGapsNeg.flowGapSteps, [3, 4])
  assert.equal(resGapsNeg.dataCoveragePct, 60) // 3 / 5 span steps [2..6]
})

test('Phase 5 hydraulic impact fixtures E-G: service threshold edge cases, union dedup, ambiguous range, and missing heads', () => {
  // Construct 5 intervals (steps 4..8) exercising all 4 threshold boundary rules + deduplication
  const healthyNodeHeadsByStep = new Map()
  const candMap = new Map()
  for (const st of [4, 5, 6, 7, 8]) {
    healthyNodeHeadsByStep.set(
      st,
      new Map([
        ['J_DROP_13_11', 13.0], // Affected across all 5 intervals -> count once!
        ['J_EQ12_TO_119', 12.0], // Healthy === 12 -> 11.9 -> Affected!
        ['J_ALREADY_LOW', 11.0], // Already < 12 -> 10.0 -> NOT newly affected
        ['J_EQ12_HOLD', 13.0], // Candidate === 12.0 -> NOT below 12
      ])
    )
    candMap.set(
      st,
      new Map([
        ['J_DROP_13_11', 11.0],
        ['J_EQ12_TO_119', 11.9],
        ['J_ALREADY_LOW', 10.0],
        ['J_EQ12_HOLD', 12.0],
      ])
    )
  }
  const candidateNodeHeadsByCandidate = new Map([['CAND-OK', candMap]])

  const imp = computeHydraulicImpact({
    healthyNodeHeadsByStep,
    candidateNodeHeadsByCandidate,
    candidateId: 'CAND-OK',
    flaggedSteps: [4, 5, 6, 7, 8, 6], // includes duplicate step 6
    serviceThresholdM: 12.0,
    terminalStep: 12,
  })
  // E & F checks
  assert.equal(imp.affectedNodeCount, 2)
  assert.deepEqual(imp.affectedNodeIds, ['J_DROP_13_11', 'J_EQ12_TO_119'])
  assert.equal(imp.validServiceIntervals, 5)
  assert.equal(imp.impactAvailable, true)
  assert.equal(imp.impactStatus, 'nodes_affected')
  assert.equal(imp.maxPressureDeficitM, 2.0)

  // G. Missing candidate heads must NOT be interpreted as 0 affected junctions
  const partialCand = new Map([[4, new Map([['J_DROP_13_11', 11.0]])]]) // missing other nodes & steps
  const badHeadsMap = new Map([['CAND-PARTIAL', partialCand]])
  const missingImp = computeHydraulicImpact({
    healthyNodeHeadsByStep,
    candidateNodeHeadsByCandidate: badHeadsMap,
    candidateId: 'CAND-PARTIAL',
    flaggedSteps: [4, 5],
    serviceThresholdM: 12.0,
  })
  assert.equal(missingImp.affectedNodeCount, null)
  assert.equal(missingImp.impactAvailable, false)
  assert.equal(missingImp.impactStatus, 'unknown_unavailable')

  // Invalid candidate ID
  const unknownCand = computeHydraulicImpact({
    healthyNodeHeadsByStep,
    candidateNodeHeadsByCandidate,
    candidateId: 'NON_EXISTENT_ID',
    flaggedSteps: [4, 5],
  })
  assert.equal(unknownCand.affectedNodeCount, null)
  assert.equal(unknownCand.impactAvailable, false)
  assert.equal(unknownCand.impactStatus, 'unknown_unavailable')

  // Ambiguous localisation impact range across multiple plausible candidates
  const candZeroMap = new Map()
  for (const st of [4, 5]) {
    candZeroMap.set(
      st,
      new Map([
        ['J_DROP_13_11', 12.5],
        ['J_EQ12_TO_119', 12.0],
        ['J_ALREADY_LOW', 10.5],
        ['J_EQ12_HOLD', 12.8],
      ])
    )
  }
  const range = computeAmbiguousImpactRange({
    healthyNodeHeadsByStep,
    candidateNodeHeadsByCandidate: new Map([
      ['CAND-OK', candMap],
      ['CAND-ZERO', candZeroMap],
    ]),
    candidateIds: ['CAND-OK', 'CAND-ZERO'],
    flaggedSteps: [4, 5],
  })
  assert.equal(range.minAffectedNodes, 0)
  assert.equal(range.maxAffectedNodes, 2)
  assert.equal(range.uncertain, true)
})

test('Phase 5 prioritisation H: weight validation, equal volumes, zero-impact vs missing-impact, deferred, ties, dedup', () => {
  // Invalid weights must throw
  assert.throws(() => computeIncidentPriorityQueue([{ run: 'r1', zone: 'N', lossLitres: 100 }], { priorityLossWeight: 0.7, priorityImpactWeight: 0.5 }))

  // Equal volumes & differing impacts -> 60% loss + 40% impact differentiates
  const weighted = computeIncidentPriorityQueue([
    { run: 'r1', zone: 'N', lossLitres: 500, affectedNodes: 4 },
    { run: 'r2', zone: 'S', lossLitres: 500, affectedNodes: 1 },
  ])
  assert.equal(weighted[0].zone, 'N')
  assert.equal(weighted[0].priority, 100)
  assert.equal(weighted[1].priority, 70) // 60 + 40*(1/4) = 70
  assert.equal(weighted[0].rank, 1)
  assert.equal(weighted[1].rank, 2)

  // Zero-impact cohort preserves 0.6/0.4 split cleanly (60 pts max, NOT 100 pts)
  const zeroCohort = computeIncidentPriorityQueue([
    { run: 'rA', zone: 'CTR', lossLitres: 400, affectedNodes: 0, impactAvailable: true },
    { run: 'rB', zone: 'NE', lossLitres: 200, affectedNodes: 0, impactAvailable: true },
  ])
  assert.equal(zeroCohort[0].priority, 60)
  assert.equal(zeroCohort[1].priority, 30)
  assert.equal(zeroCohort[0].zeroImpactDrivenByVolume, true)

  // Missing impact in mixed cohort marks entry deferred without fabricating 0 nodes or redistributing weights
  const mixedCohort = computeIncidentPriorityQueue([
    { run: 'rFull', zone: 'W', lossLitres: 400, affectedNodes: 2, impactAvailable: true },
    { run: 'rMiss', zone: 'E', lossLitres: 400, affectedNodes: null, impactAvailable: false },
  ])
  assert.equal(mixedCohort[0].zone, 'W')
  assert.equal(mixedCohort[0].isDeferred, false)
  assert.equal(mixedCohort[1].zone, 'E')
  assert.equal(mixedCohort[1].isDeferred, true)
  assert.equal(mixedCohort[1].priority, 60)

  // Deterministic tie-breaking & deduplication
  const ties = computeIncidentPriorityQueue([
    { run: 'r2', zone: 'W', lossLitres: 300, affectedNodes: 0 },
    { run: 'r1', zone: 'CTR', lossLitres: 300, affectedNodes: 0 },
    { run: 'r2', zone: 'W', lossLitres: 300, affectedNodes: 0 },
  ])
  assert.equal(ties.length, 2)
  assert.equal(ties[0].zone, 'CTR') // alphabetical tie-break after identical priority & loss
  assert.equal(ties[1].zone, 'W')

  // Single-incident cohort warning flag
  const single = computeIncidentPriorityQueue([{ run: 'solo', zone: 'N', lossLitres: 120, affectedNodes: 2 }])
  assert.equal(single[0].singleIncidentCohort, true)
})

test('Phase 5 full contract: actual citywide healthy/candidate node-head CSVs (585 & 42,120 rows) + causality & recovery', () => {
  const b = 'digital_twin/output/citywide-200ccc4e9834'
  const twin = buildDigitalTwinContext({
    manifest: JSON.parse(readRepoFile(`${b}/manifest.json`)),
    validation: JSON.parse(readRepoFile(`${b}/validation.json`)),
    modelAssumptions: JSON.parse(readRepoFile(`${b}/model_assumptions.json`)),
    geography: JSON.parse(readRepoFile(`${b}/geography.json`)),
    boundaryGeojson: JSON.parse(readRepoFile(`${b}/boundary.geojson`)),
    networkGeojson: JSON.parse(readRepoFile(`${b}/network.geojson`)),
    roadCorridorsGeojson: JSON.parse(readRepoFile(`${b}/road_corridors.geojson`)),
    nodesCsv: readRepoFile(`${b}/nodes.csv`),
    pipesCsv: readRepoFile(`${b}/pipes.csv`),
    sensorsCsv: readRepoFile(`${b}/sensors.csv`),
    sensorCoverageCsv: readRepoFile(`${b}/sensor_coverage.csv`),
    healthyBaseline: JSON.parse(readRepoFile(`${b}/healthy_baseline.json`)),
    normalBaseline: JSON.parse(readRepoFile(`${b}/normal_baseline.json`)),
    exampleRuns: JSON.parse(readRepoFile(`${b}/example_runs.json`)),
    exampleScenariosCsv: readRepoFile(`${b}/example_scenarios.csv`),
    blindRuns: JSON.parse(readRepoFile(`${b}/blind_runs.json`)),
    pressureSignaturesCsv: readRepoFile(`${b}/pressure_signatures.csv`),
    leakSensorSensitivityCsv: readRepoFile(`${b}/leak_sensor_sensitivity.csv`),
    demandAllocationCsv: readRepoFile(`${b}/demand_allocation.csv`),
    healthyNodeHeadsCsv: readRepoFile(`${b}/healthy_node_heads.csv`),
    candidateNodeHeadsCsv: readRepoFile(`${b}/candidate_node_heads.csv`),
  })

  // Verify exact row & unique dimension counts from ANALYTICS_HANDOFF.md
  assert.equal(twin.headTableStats.healthyRowCount, 585)
  assert.equal(twin.headTableStats.candidateRowCount, 42120)
  assert.equal(twin.headTableStats.healthyNodeCount, 45)
  assert.equal(twin.headTableStats.candidateCount, 72)
  assert.equal(twin.headTableStats.duplicateKeyCount, 0)
  assert.equal(twin.headTableStats.invalidRowCount, 0)

  // city-CTR-sudden integrates completed intervals 4..11 (8 intervals, excluding terminal step 12) + 0 affected nodes
  const ctrSudden = twin.exampleRunsById.get('city-CTR-sudden')
  const resCtr = analyzeTelemetryRun({
    history: ctrSudden,
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(resCtr.status, 'Suspected leak')
  assert.equal(resCtr.zone, 'CTR')
  assert.equal(resCtr.terminalStep, 12)
  assert.equal(resCtr.validFlowIntervals, 8) // steps 4..11 only!
  assert.equal(resCtr.affectedNodes, 0) // all nodes >= 12m in citywide model
  assert.equal(resCtr.impactSource, 'wntr_node_heads')
  assert.equal(resCtr.impactStatus, 'zero_impact')
  assert.ok(resCtr.minCandidateHeadM >= 31.9)
  assert.ok(resCtr.maxPressureDeficitM > 0)
  assert.equal(resCtr.pressureCoveragePct, 100)

  const normCtr = normalizeAnalysis(resCtr)
  assert.equal(normCtr.impactStatus, 'zero_impact')
  assert.equal(normCtr.affectedNodes, 0)
  assert.equal(normCtr.validFlowIntervals, 8)

  // Pending pre-detection step 5 accumulates 0 confirmed leak intervals; V2 detects earlier at step 7 (slice(0, 8)) and at step 9 (slice(0, 10)) strict causality covers steps 4..9 (6 intervals)
  const step5Pending = analyzeTelemetryRun({
    history: ctrSudden.slice(0, 6),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.notEqual(step5Pending.status, 'Suspected leak')
  assert.equal(step5Pending.lossLitres, null)

  const step7Causal = analyzeTelemetryRun({
    history: ctrSudden.slice(0, 8),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(step7Causal.status, 'Suspected leak')
  assert.equal(step7Causal.validFlowIntervals, 4) // steps 4,5,6,7 (timely within onset window)

  const step9Causal = analyzeTelemetryRun({
    history: ctrSudden.slice(0, 10),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  const misleadingLabel = ctrSudden.slice(0, 10).map(r => ({ ...r, run: 'city-normal' }))
  const step9Renamed = analyzeTelemetryRun({
    history: misleadingLabel,
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(step9Causal.status, 'Suspected leak')
  assert.equal(step9Causal.validFlowIntervals, 6) // steps 4,5,6,7,8,9 (strictly <= 9)
  assert.equal(step9Causal.lossLitres, step9Renamed.lossLitres)
  assert.equal(step9Causal.affectedNodes, 0)
  assert.equal(step9Causal.financialImpactInr, step9Renamed.financialImpactInr)

  // Normal, Refill, and Spike produce no suspected leak water loss
  for (const cleanId of ['city-normal', 'city-refill', 'city-CTR-spike']) {
    const cleanRes = analyzeTelemetryRun({
      history: twin.exampleRunsById.get(cleanId),
      reference: twin.healthyBaseline,
      network: twin.network,
      digitalTwin: twin,
    })
    assert.equal(cleanRes.lossLitres, null)
    assert.equal(cleanRes.financialImpactInr, null)
    assert.equal(cleanRes.affectedNodes, null)
  }

  // Recovered incident retains volume, cost, impact, and timestamps; rewind to step 0 clears everything
  const recoveredLeak = makeBaseline(13).map((row, st) => ({
    run: 'fx-phase5-recover',
    step: st,
    sensors: {
      ...row.sensors,
      ...(st >= 3 && st <= 7 ? { 'BLR-CTR-Q0': row.sensors['BLR-CTR-Q0'] + 0.25 } : {}),
    },
  }))
  const recRes = analyzeTelemetryRun({
    history: recoveredLeak,
    reference: makeBaseline(13),
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(recRes.status, 'Review needed')
  assert.equal(recRes.recoveryStatus, 'recovered')
  assert.equal(recRes.validFlowIntervals, 5) // steps 3..7
  assert.equal(recRes.lossLitres, 375) // 5 * 0.25 * 300 = 375 L
  assert.equal(recRes.financialImpactInr, 10.5) // 375/1000 * 28 = 10.5 INR
  assert.equal(recRes.incidents[0].recoveryStep, 9)

  const reset0 = analyzeTelemetryRun({
    history: recoveredLeak.slice(0, 1),
    reference: makeBaseline(13),
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(reset0.status, 'Normal')
  assert.equal(reset0.lossLitres, null)
  assert.equal(reset0.incidents.length, 0)
})
