import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildReferenceContext,
  compareToHistoricalLeakage,
  estimateFinancialImpactInr,
  referenceData,
} from '../referenceData.js'
import {
  STEP_DURATION_SECONDS,
  analyzeTelemetryRun,
  calibrateThresholds,
  computeIncidentPriorityQueue,
  evaluatePredictions,
} from '../analyticsEngine.js'
import { normalizeAnalysis } from '../analysis.js'
import { parseReplay } from '../monitor/telemetryCore.js'
import { parseNetworkFiles } from '../network/adapter.js'
import {
  buildDigitalTwinContext,
  computeHydraulicImpact,
  matchPressureSignature,
} from '../digitalTwinAdapter.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '../../../..')

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8')
}

function loadCitywideTwinContextForTest() {
  const b = 'digital_twin/output/citywide-200ccc4e9834'
  return buildDigitalTwinContext({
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
  })
}

test('referenceData consumes processed JSON files without hardcoded overrides', () => {
  assert.equal(referenceData.bwssb.totalWaterReceiptsMl, 42223)
  assert.equal(referenceData.bwssb.accountedConsumptionMl, 21427)
  assert.equal(referenceData.bwssb.nrwPct, 49.2528)
  assert.ok(Math.abs(referenceData.bwssb.domesticShareOfAccountedPct - 79.3018) < 1e-4)
  assert.equal(referenceData.bwssb.avgPerCapitaLpcd, 65)
  assert.equal(referenceData.bwssb.avgCostPerKlInr, 28)

  const rates = referenceData.leakage.physicalPriors.map(p => p.mean_l_per_s).sort((a, b) => a - b)
  assert.deepEqual(rates, [0.024444, 0.025, 0.038333, 0.113889])
  assert.equal(referenceData.leakage.excludedCategoryCount, 2)
  assert.equal(referenceData.bwssb.isKengeriSpecific, false)
  assert.equal(referenceData.leakage.isKengeriSpecific, false)

  // Verify regenerated JSON values flow dynamically through buildReferenceContext
  const customCtx = buildReferenceContext(
    {
      calculated_metrics: {
        consumption: { total_water_received_ml: 50000, total_accounted_consumption_ml: 30000, calculated_nrw_pct: 40 },
        infrastructure: { avg_cost_of_water_rs_per_kl: 35, avg_per_capita_consumption_lpcd: 70 },
      },
    },
    {
      wntr_digital_twin_reference: {
        physical_category_priors: [{ category: 'Test', mean_l_per_s: 0.05 }],
        excluded_non_physical_categories: [],
      },
    }
  )
  assert.equal(customCtx.bwssb.avgCostPerKlInr, 35)
  assert.equal(customCtx.leakage.minPhysicalRateLps, 0.05)
})

test('normal supply and temporary spikes do not trigger Suspected leak', () => {
  const healthyCsv = parseReplay(readRepoFile('data/healthy_reference.csv'))
  const normalResult = analyzeTelemetryRun({ history: healthyCsv, reference: healthyCsv })
  assert.equal(normalResult.status, 'Normal')
  assert.equal(normalResult.zone, null)
  assert.equal(normalResult.lossLitres, null)
  assert.equal(normalResult.localisationStatus, 'unavailable')

  // Single-step spike on step 5 must yield Review needed, not Suspected leak
  const spikeRun = healthyCsv.slice(0, 6).map(r =>
    r.step === 5
      ? { ...r, flow_lps: r.flow_lps + 1.5, head_m: [r.head_m[0] - 0.2, r.head_m[1] - 1.5, r.head_m[2] - 0.2] }
      : r
  )
  const spikeResult = analyzeTelemetryRun({ history: spikeRun, reference: healthyCsv })
  assert.equal(spikeResult.status, 'Review needed')
  assert.equal(spikeResult.lossLitres, null)

  // Uniform refill pulse at peak (step 5) yields Review needed without assigning a leak zone
  const refillPeak = analyzeTelemetryRun({
    history: [
      { run: 'r-refill', step: 0, flow_lps: 10.2, head_m: [30.1, 29.8, 30.0] },
      { run: 'r-refill', step: 1, flow_lps: 10.4, head_m: [30.0, 29.7, 29.9] },
      { run: 'r-refill', step: 2, flow_lps: 10.3, head_m: [30.2, 29.9, 30.1] },
      { run: 'r-refill', step: 3, flow_lps: 11.0, head_m: [29.8, 29.4, 29.7] },
      { run: 'r-refill', step: 4, flow_lps: 12.0, head_m: [29.5, 29.1, 29.4] },
      { run: 'r-refill', step: 5, flow_lps: 12.7, head_m: [29.3, 28.9, 29.2] },
    ],
    reference: healthyCsv,
  })
  assert.equal(refillPeak.status, 'Review needed')
  assert.equal(refillPeak.zone, null)
  assert.equal(refillPeak.lossLitres, null)
})

test('suspected leak computes residuals, 300s water loss, financial INR impact, and provisional zone', () => {
  const healthyCsv = parseReplay(readRepoFile('data/healthy_reference.csv'))
  const r17Csv = parseReplay(readRepoFile('data/readings_r17.csv'))
  const network = parseNetworkFiles({
    nodesText: readRepoFile('data/nodes_demo.csv'),
    pipesText: readRepoFile('data/pipes_demo.csv'),
    sensorsText: readRepoFile('data/sensors_demo.csv'),
  })

  const res = analyzeTelemetryRun({ history: r17Csv, reference: healthyCsv, network })
  assert.equal(res.status, 'Suspected leak')
  assert.equal(res.zone, 'B')
  assert.equal(res.localisationStatus, 'provisional')
  assert.equal(res.affectedNodes, 4)

  // Latest step 9: observed 14.8 - expected 10.2 = +4.6 L/s; P2 deficit = 29.8 - 21.2 = 8.6 m
  assert.equal(res.latestResiduals.flowResidualLps, 4.6)
  assert.equal(res.latestResiduals.pressureDeficitsM[1], 8.6)

  // Suspected steps 3..9 positive excess sum: 1.0+2.1+2.8+3.6+3.8+4.2+4.6 = 22.1 L/s * 300s = 6630 L
  assert.equal(STEP_DURATION_SECONDS, 300)
  assert.equal(res.lossLitres, 6630)

  // Financial impact: 6630 / 1000 * 28 = 185.64 INR
  assert.equal(res.financialImpactInr, 185.64)
  assert.equal(estimateFinancialImpactInr(6630).costInr, 185.64)
  assert.equal(res.historicalComparison.band, 'above')
  assert.equal(res.historicalComparison.excludedCommercialCategories, 2)

  // Resetting replay back to step 0 clears previous analytical findings
  const resetRes = analyzeTelemetryRun({ history: r17Csv.slice(0, 1), reference: healthyCsv, network })
  assert.equal(resetRes.status, 'Normal')
  assert.equal(resetRes.zone, null)
  assert.equal(resetRes.lossLitres, null)
  assert.equal(resetRes.financialImpactInr, null)
})

test('missing readings, duplicate samples, invalid records, and threshold calibration are handled safely', () => {
  const healthyCsv = parseReplay(readRepoFile('data/healthy_reference.csv'))

  // Missing P2 in r18 (gap scenario) at step 5 flags P2 missing without crashing
  const gapRows = [
    { run: 'r18', step: 0, flow_lps: 10.1, head_m: [30.0, 30.4, 29.8] },
    { run: 'r18', step: 1, flow_lps: 10.3, head_m: [30.1, 30.2, 29.6] },
    { run: 'r18', step: 2, flow_lps: 11.0, head_m: [29.8, 29.6, 29.1] },
    { run: 'r18', step: 3, flow_lps: 12.5, head_m: [28.4, null, 26.3] },
    { run: 'r18', step: 4, flow_lps: 12.1, head_m: [28.6, null, 27.2] },
    { run: 'r18', step: 5, flow_lps: 11.8, head_m: [29.1, null, 28.3] },
  ]
  const gapMid = analyzeTelemetryRun({ history: gapRows, reference: healthyCsv })
  assert.equal(gapMid.status, 'Suspected leak')
  assert.ok(gapMid.missingChannels.includes('P2'))

  // Duplicate steps must not double-count water loss
  const r17Csv = parseReplay(readRepoFile('data/readings_r17.csv'))
  const withDuplicates = [...r17Csv, r17Csv[5], r17Csv[6]]
  const dupRes = analyzeTelemetryRun({ history: withDuplicates, reference: healthyCsv })
  assert.equal(dupRes.duplicateCount, 2)
  assert.equal(dupRes.lossLitres, 6630)

  // Invalid values are ignored safely
  const withInvalid = [
    ...r17Csv,
    { run: 'r17', step: 10, flow_lps: -5, head_m: [28, 22, 28] },
    { run: 'r17', step: -1, flow_lps: 12, head_m: [28, 22, 28] },
  ]
  const invRes = analyzeTelemetryRun({ history: withInvalid, reference: healthyCsv })
  assert.equal(invRes.invalidCount, 2)
  assert.equal(invRes.lossLitres, 6630)

  // Threshold calibration uses healthy residuals and never falls down to 0.024-0.114 L/s
  const noisyResiduals = Array.from({ length: 6 }, (_, i) => ({
    flowResidualLps: i % 2 === 0 ? 0.45 : -0.35,
    pressureDeficitsM: [0.5, 0.4, 0.6],
  }))
  const cal = calibrateThresholds(healthyCsv, undefined, noisyResiduals)
  assert.equal(cal.mode, 'calibrated_from_healthy_residuals')
  assert.ok(cal.flowThresholdLps >= 0.5)
  assert.ok(cal.flowThresholdLps > 0.113889)

  // Historical comparison bands
  assert.equal(compareToHistoricalLeakage(0.01).band, 'below')
  assert.equal(compareToHistoricalLeakage(0.038).band, 'within')
  assert.equal(compareToHistoricalLeakage(0.5).band, 'above')
})

test('dynamic repair queue handles zero denominators, missing impact, and distinct incidents', () => {
  const ranked = computeIncidentPriorityQueue([
    { run: 'r17', zone: 'B', lossLitres: 6630, affectedNodes: 4 },
    { run: 'r19', zone: 'A', lossLitres: 3315, affectedNodes: 2 },
    { run: 'r17', zone: 'B', lossLitres: 6630, affectedNodes: 4 }, // duplicate run:zone
  ])
  assert.equal(ranked.length, 2)
  assert.equal(ranked[0].zone, 'B')
  assert.equal(ranked[0].priority, 100)
  assert.equal(ranked[1].zone, 'A')
  assert.equal(ranked[1].priority, 50)

  // Zero / missing impact data must not produce NaN
  const noImpact = computeIncidentPriorityQueue([
    { run: 'r1', zone: 'C', lossLitres: 0, affectedNodes: null },
    { run: 'r2', zone: 'A', lossLitres: 1000, affectedNodes: null },
  ])
  assert.equal(noImpact[0].zone, 'A')
  assert.equal(noImpact[0].priority, 60)
  assert.equal(noImpact[1].priority, 0)
})

test('evaluation calculates real metrics only when independent truth and predictions exist', () => {
  assert.equal(evaluatePredictions(null, []), null)
  assert.equal(evaluatePredictions([{ run: 'r1', status: 'Normal' }], []), null)

  const metrics = evaluatePredictions(
    [
      { run: 'r17', status: 'Suspected leak', zone: 'B', detect_step: 4, lossLitres: 6630 },
      { run: 'r-normal', status: 'Normal', zone: null },
    ],
    [
      { run: 'r17', is_leak: true, true_zone: 'B', leak_start_step: 3, true_loss_litres: 6500 },
      { run: 'r-normal', is_leak: false },
    ]
  )
  assert.equal(metrics.matchedRuns, 2)
  assert.equal(metrics.hits, 1)
  assert.equal(metrics.falseAlarms, 0)
  assert.equal(metrics.zoneAccuracyPct, 100)
  assert.equal(metrics.medianDelayMin, 5)
  assert.equal(metrics.volumeMaeLitres, 130)

  // Dynamic zone normalization supports both citywide zones (CTR..NW) and legacy zones (A..C)
  const cityMqtt = normalizeAnalysis({
    status: 'Suspected leak',
    zone: 'NW',
    alternative: 'W',
    estimated_loss_litres: 500,
    reason: 'Citywide MQTT test',
  })
  assert.equal(cityMqtt.zone, 'NW')
  assert.equal(cityMqtt.financialImpactInr, 14)

  const cityQueue = computeIncidentPriorityQueue([
    { run: 'r-ne', zone: 'NE', lossLitres: 2000, affectedNodes: null },
    { run: 'r-sw', zone: 'SW', lossLitres: 1000, affectedNodes: null },
  ])
  assert.equal(cityQueue.length, 2)
  assert.equal(cityQueue[0].zone, 'NE')
  assert.equal(cityQueue[0].priority, 60)
  assert.equal(cityQueue[1].priority, 30)
})

test('Citywide 9-zone Digital Twin bundle integrates end-to-end with dynamic sensors, signatures, and loss', () => {
  const twin = loadCitywideTwinContextForTest()
  assert.equal(twin.bundle, 'citywide-200ccc4e9834')
  assert.equal(Object.keys(twin.zones).length, 9)
  assert.equal(twin.network.counts.zones, 9)
  assert.equal(twin.network.counts.nodes, 54)
  assert.equal(twin.network.counts.pipes, 65)
  assert.equal(twin.network.counts.sensors, 36)
  assert.equal(twin.network.counts.connectedNodes, 54)
  assert.deepEqual(twin.network.counts.disconnectedNodes, [])
  assert.equal(twin.healthyBaseline.length, 13)
  assert.equal(twin.exampleRunsById.size, 38)
  assert.equal(twin.blindRunsById.size, 12)
  assert.equal(twin.signaturesByStep.size, 13)
  assert.equal(twin.signaturesByStep.get(0).length, 72)

  // Verify no hidden evaluator ground truth exists inside exposed bundle
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'digital_twin/output/citywide-200ccc4e9834/truth.csv')), false)

  // 1. Normal and refill operations yield Normal status with no fabricated loss
  const normalRes = analyzeTelemetryRun({
    history: twin.exampleRunsById.get('city-normal'),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(normalRes.status, 'Normal')
  assert.equal(normalRes.lossLitres, null)

  const refillRes = analyzeTelemetryRun({
    history: twin.exampleRunsById.get('city-refill'),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(refillRes.status, 'Normal')
  assert.equal(refillRes.lossLitres, null)

  // 2. Offline sensor channels remain null across steps 3..8 and are flagged cleanly
  const offlineMid = analyzeTelemetryRun({
    history: twin.exampleRunsById.get('city-CTR-offline').slice(0, 6),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.ok(offlineMid.missingChannels.includes('BLR-CTR-P2'))
  assert.equal(offlineMid.latestResiduals.sensorResiduals['BLR-CTR-P2'], null)

  // 3. Per-zone CUSUM + simulator noise priors detect sustained city-W-sudden (major) while small city-CTR-gradual stays below noise floor
  const suddenW = analyzeTelemetryRun({
    history: twin.exampleRunsById.get('city-W-sudden'),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.ok(suddenW.latestResiduals.topZoneFlowResidualLps > 0.1)
  assert.equal(suddenW.status, 'Suspected leak')
  assert.equal(suddenW.zone, 'W')

  const gradualCtr = analyzeTelemetryRun({
    history: twin.exampleRunsById.get('city-CTR-gradual'),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(gradualCtr.status, 'Normal')

  // 4. Multi-zone signature matching localises a persistent suprathreshold NE disturbance at active step 7 without reading run IDs
  const injectedNe = twin.healthyBaseline.slice(0, 8).map(row => {
    if (row.step < 4) return { run: 'synthetic-test', step: row.step, sensors: { ...row.sensors } }
    return {
      run: 'synthetic-test',
      step: row.step,
      sensors: {
        ...row.sensors,
        'BLR-NE-Q0': row.sensors['BLR-NE-Q0'] + 1.2,
        'BLR-NE-P1': row.sensors['BLR-NE-P1'] - 0.8,
        'BLR-NE-P2': row.sensors['BLR-NE-P2'] - 2.1,
        'BLR-NE-P3': row.sensors['BLR-NE-P3'] - 0.5,
      },
    }
  })
  const neRes = analyzeTelemetryRun({
    history: injectedNe,
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(neRes.status, 'Suspected leak')
  assert.equal(neRes.localisationStatus, 'signature_matched')
  assert.equal(neRes.zone, 'NE')
  assert.ok(neRes.candidateNode.startsWith('BLR-NE-'))
  assert.equal(neRes.lossLitres, Number((4 * 1.2 * 300).toFixed(1)))
  assert.equal(neRes.financialImpactInr, Number(((1440 / 1000) * 28).toFixed(2)))
  assert.equal(neRes.impactSource, 'unavailable_citywide_node_heads')
  assert.equal(neRes.affectedNodes, null)
  assert.equal(neRes.priority, 60)

  // 5. Resetting replay back to step 0 clears analytical findings
  const resetNe = analyzeTelemetryRun({
    history: injectedNe.slice(0, 1),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(resetNe.status, 'Normal')
  assert.equal(resetNe.zone, null)
  assert.equal(resetNe.lossLitres, null)

  // 6. Direct 36-channel pressure signature match returns best candidate in target zone
  const neRow = twin.signaturesByStep.get(6).find(c => c.candidateId === 'BLR-NE-J2-major')
  assert.ok(neRow)
  const sig = matchPressureSignature({
    step: 6,
    observedResiduals: neRow.residuals,
    signaturesByStep: twin.signaturesByStep,
  })
  assert.equal(sig.best.candidateId, 'BLR-NE-J2-major')
  assert.equal(sig.best.zone, 'NE')

  // 7. parseReplay handles native citywide JSONL lines cleanly
  const jsonlSample = JSON.stringify(twin.exampleRunsById.get('city-CTR-offline')[4])
  const parsedReplay = parseReplay(jsonlSample)
  assert.equal(parsedReplay.length, 1)
  assert.equal(parsedReplay[0].sensors['BLR-CTR-P2'], null)
})
