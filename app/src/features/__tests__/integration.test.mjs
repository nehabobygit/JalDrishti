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

function loadTwinContextForTest() {
  const b = 'digital_twin/output/bundle-69722e85118a'
  return buildDigitalTwinContext({
    manifest: JSON.parse(readRepoFile(`${b}/manifest.json`)),
    geography: JSON.parse(readRepoFile(`${b}/geography.json`)),
    networkGeojson: JSON.parse(readRepoFile(`${b}/network.geojson`)),
    landmarksGeojson: JSON.parse(readRepoFile(`${b}/landmarks.geojson`)),
    nodesCsv: readRepoFile(`${b}/nodes.csv`),
    pipesCsv: readRepoFile(`${b}/pipes.csv`),
    sensorsCsv: readRepoFile(`${b}/sensors.csv`),
    healthyBaseline: JSON.parse(readRepoFile(`${b}/healthy_baseline.json`)),
    normalBaseline: JSON.parse(readRepoFile(`${b}/normal_baseline.json`)),
    exampleRuns: JSON.parse(readRepoFile(`${b}/example_runs.json`)),
    exampleScenariosCsv: readRepoFile(`${b}/example_scenarios.csv`),
    blindRuns: JSON.parse(readRepoFile(`${b}/blind_runs.json`)),
    pressureSignaturesCsv: readRepoFile(`${b}/pressure_signatures.csv`),
    healthyNodeHeadsCsv: readRepoFile(`${b}/healthy_node_heads.csv`),
    candidateNodeHeadsCsv: readRepoFile(`${b}/candidate_node_heads.csv`),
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

  // normalizeAnalysis enriches MQTT packets with financial impact using processed BWSSB tariff
  const mqttNorm = normalizeAnalysis({
    status: 'Suspected leak',
    zone: 'B',
    estimated_loss_litres: 1000,
    reason: 'MQTT detector result',
  })
  assert.equal(mqttNorm.financialImpactInr, 28)
})

test('Digital Twin bundle integrates end-to-end with signature localisation, node impact, and scenarios', () => {
  const twin = loadTwinContextForTest()
  assert.equal(twin.bundle, 'bundle-69722e85118a')
  assert.equal(twin.network.counts.nodes, 13)
  assert.equal(twin.network.counts.pipes, 12)
  assert.equal(twin.network.counts.connectedNodes, 13)
  assert.equal(twin.healthyBaseline.length, 13)
  assert.equal(twin.exampleRunsById.size, 10)
  assert.equal(twin.blindRunsById.size, 12)

  // Verify no ground truth files exist inside bundle
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'digital_twin/output/bundle-69722e85118a/truth.csv')), false)

  // 1. Normal operation
  const normalRes = analyzeTelemetryRun({
    history: twin.exampleRunsById.get('example-normal'),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(normalRes.status, 'Normal')
  assert.equal(normalRes.lossLitres, null)

  // 2. Refill pulse & Demand spike do not trigger Suspected leak
  const refillPulse = analyzeTelemetryRun({
    history: twin.exampleRunsById.get('example-refill').slice(0, 2),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(refillPulse.status, 'Review needed')
  assert.equal(refillPulse.zone, null)

  const spikePeak = analyzeTelemetryRun({
    history: twin.exampleRunsById.get('example-spike').slice(0, 6),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(spikePeak.status, 'Review needed')

  // 3. Gradual leak (A4) -> Suspected leak, Zone A signature match, dynamic loss & INR
  const gradualRes = analyzeTelemetryRun({
    history: twin.exampleRunsById.get('example-gradual'),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(gradualRes.status, 'Suspected leak')
  assert.equal(gradualRes.localisationStatus, 'signature_matched')
  assert.equal(gradualRes.zone, 'A')
  assert.ok(gradualRes.candidateNode.startsWith('A'))
  assert.ok(gradualRes.lossLitres > 0)
  assert.equal(gradualRes.financialImpactInr, Number(((gradualRes.lossLitres / 1000) * 28).toFixed(2)))

  // 4. Sudden leak (C4) -> Suspected leak, Zone C (C4), affectedNodes = 1 (C4 < 12 m)
  const suddenRes = analyzeTelemetryRun({
    history: twin.exampleRunsById.get('example-sudden'),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(suddenRes.status, 'Suspected leak')
  assert.equal(suddenRes.zone, 'C')
  assert.equal(suddenRes.candidateNode, 'C4')
  assert.equal(suddenRes.affectedNodes, 1)
  assert.deepEqual(suddenRes.affectedNodeIds, ['C4'])

  // 5. Offline P2 sensor during B4 leak (step 5): P2 is null, yet Q0 + P1/P3 signatures localize Zone B
  const offlineMid = analyzeTelemetryRun({
    history: twin.exampleRunsById.get('example-offline').slice(0, 6),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(offlineMid.status, 'Suspected leak')
  assert.ok(offlineMid.missingChannels.includes('P2'))
  assert.equal(offlineMid.zone, 'B')
  assert.equal(offlineMid.candidateNode, 'B4')

  // 6. Changing an observation dynamically updates analytics output
  const mutatedNormal = twin.exampleRunsById.get('example-normal').map(r =>
    r.step >= 6 ? { ...r, flow_lps: r.flow_lps + 13.68, head_m: [r.head_m[0], r.head_m[1] - 7.19, r.head_m[2]] } : r
  )
  const mutatedRes = analyzeTelemetryRun({
    history: mutatedNormal,
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(mutatedRes.status, 'Suspected leak')
  assert.equal(mutatedRes.zone, 'B')

  // 7. Scenario reset back to step 0 clears findings
  const resetGradual = analyzeTelemetryRun({
    history: twin.exampleRunsById.get('example-gradual').slice(0, 1),
    reference: twin.healthyBaseline,
    network: twin.network,
    digitalTwin: twin,
  })
  assert.equal(resetGradual.status, 'Normal')
  assert.equal(resetGradual.lossLitres, null)
  assert.equal(resetGradual.zone, null)

  // 8. Direct signature & impact helpers match Digital Twin expectations
  const sig = matchPressureSignature({
    step: 6,
    flowResidualLps: 24.5257,
    pressureDeficitsM: [0, 0, 22.47],
    signaturesByStep: twin.signaturesByStep,
  })
  assert.equal(sig.best.candidateId, 'cand-C4-severe')
  const impact = computeHydraulicImpact({
    healthyNodeHeadsByStep: twin.healthyNodeHeadsByStep,
    candidateNodeHeadsByCandidate: twin.candidateNodeHeadsByCandidate,
    candidateId: 'cand-C4-severe',
    flaggedSteps: [4, 5, 6, 7, 8, 9],
    serviceThresholdM: 12.0,
  })
  assert.deepEqual(impact.affectedNodeIds, ['C4'])
})
