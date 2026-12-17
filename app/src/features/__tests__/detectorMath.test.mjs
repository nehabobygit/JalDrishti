import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_DETECTOR_CONFIG,
  advanceZoneCusum,
  analyzeTelemetryRun,
  calibrateThresholds,
  computeCausalAdjustedBaseline,
  createZoneCusumState,
  median,
  medianAbsoluteDeviation,
  robustStdDev,
  sampleStdDev,
  standardizedResidual,
} from '../analyticsEngine.js'

const ZONES = ['CTR', 'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']

function makeSyntheticCityBaseline(steps = 13, flowPerZone = 1.2, pressure = 45.0) {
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

test('robust statistics helpers: median, MAD, sampleStdDev, robustSigma, zero-variance, standardizedResidual', () => {
  // Odd & even medians
  assert.equal(median([5, 1, 9]), 5)
  assert.equal(median([10, 2, 6, 4]), 5)
  assert.equal(median([null, NaN, Infinity, 4, 8]), 6)
  assert.equal(median([]), null)

  // MAD = median(|x - median(x)|) -> for [1, 1, 2, 2, 4, 6, 9]: median = 2, abs devs = [1, 1, 0, 0, 2, 4, 7] -> MAD = 1
  const madRes = medianAbsoluteDeviation([1, 1, 2, 2, 4, 6, 9])
  assert.equal(madRes.median, 2)
  assert.equal(madRes.mad, 1)
  assert.equal(madRes.count, 7)

  // Sample SD uses n - 1
  // For [2, 4, 4, 4, 5, 5, 7, 9]: mean = 5, sumSq = 32, sampleVar = 32/7, sd = sqrt(32/7) = 2.1380899...
  const sd = sampleStdDev([2, 4, 4, 4, 5, 5, 7, 9])
  assert.ok(Math.abs(sd - Math.sqrt(32 / 7)) < 1e-10)
  assert.equal(sampleStdDev([42]), null)

  // robustSigma = 1.4826 * MAD
  const rob = robustStdDev([1, 1, 2, 2, 4, 6, 9])
  assert.ok(Math.abs(rob.robustSigma - 1.4826) < 1e-10)
  assert.equal(rob.zeroVariance, false)

  // Zero-variance handling does not produce NaN or divide by zero
  const zeroRob = robustStdDev([0, 0, 0, 0, 0], 0.06)
  assert.equal(zeroRob.mad, 0)
  assert.equal(zeroRob.zeroVariance, true)
  assert.equal(zeroRob.effectiveSigma, 0.06)

  // Standardized residual Z_t = (r - mu0) / sigma0
  assert.ok(Math.abs(standardizedResidual(0.18, 0.0, 0.06) - 3.0) < 1e-10)
  assert.equal(standardizedResidual(0.5, 0, 0, 0), null)
  assert.equal(standardizedResidual(null, 0, 0.06), null)
  assert.ok(Number.isFinite(standardizedResidual(0.5, 0, 0, 1e-6)))
})

test('adaptive calibration uses MAD without 0.50 L/s citywide floor and handles insufficient/noiseless data', () => {
  // Valid signed empirical healthy residuals around 0.06 L/s noise scale (not floored at 0.50 L/s!)
  const empiricalHealthy = [
    { flowResidualLps: -0.06, pressureDeficitsM: [-0.08, 0.04, 0.0] },
    { flowResidualLps: 0.06, pressureDeficitsM: [0.08, -0.04, 0.02] },
    { flowResidualLps: -0.02, pressureDeficitsM: [-0.02, 0.01, -0.03] },
    { flowResidualLps: 0.02, pressureDeficitsM: [0.02, -0.01, 0.03] },
    { flowResidualLps: 0.0, pressureDeficitsM: [0.0, 0.02, -0.02] },
    { flowResidualLps: 0.04, pressureDeficitsM: [0.05, 0.0, 0.04] },
  ]
  const cal = calibrateThresholds(null, DEFAULT_DETECTOR_CONFIG, empiricalHealthy, { isCitywide: true })
  assert.equal(cal.mode, 'calibrated_from_healthy_residuals')
  assert.equal(cal.sampleCount, 6)
  assert.ok(cal.robustSigmaFlowLps > 0 && cal.robustSigmaFlowLps < 0.1)
  assert.ok(cal.flowThresholdLps < 0.25, `Expected unclamped low-flow threshold, got ${cal.flowThresholdLps}`)

  // Noiseless healthy residuals must NOT falsely calibrate zero variance as empirical noise
  const noiseless = Array.from({ length: 8 }, () => ({
    flowResidualLps: 0,
    pressureDeficitsM: [0, 0, 0],
  }))
  const prov = calibrateThresholds(null, DEFAULT_DETECTOR_CONFIG, noiseless, { isCitywide: true })
  assert.equal(prov.mode, 'provisional_simulator_noise_assumptions')
  assert.equal(prov.robustSigmaFlowLps, 0.06)
  assert.equal(prov.flowThresholdLps, 0.18)
  assert.equal(prov.pressureThresholdM, 0.24)
})

test('one-sided upper CUSUM: accumulation, decay, threshold crossing, missing flow, and gap reset', () => {
  const cfg = { ...DEFAULT_DETECTOR_CONFIG, cusumK: 0.5, cusumH: 4.0, cusumMaxGapSteps: 2 }
  let state = createZoneCusumState('CTR', 'fixture')

  // Sustained +2.0 sigma shift: Z = 2.0, net increment = 2.0 - 0.5 = +1.5/step -> crosses 4.0 at step 2 (4.5)
  state = advanceZoneCusum(state, { step: 0, residualLps: 0.12, mu0: 0, sigma0: 0.06, config: cfg })
  assert.equal(state.cusum, 1.5)
  assert.equal(state.thresholdCrossing, false)

  state = advanceZoneCusum(state, { step: 1, residualLps: 0.12, mu0: 0, sigma0: 0.06, config: cfg })
  assert.equal(state.cusum, 3.0)
  assert.equal(state.thresholdCrossing, false)

  state = advanceZoneCusum(state, { step: 2, residualLps: 0.12, mu0: 0, sigma0: 0.06, config: cfg })
  assert.equal(state.cusum, 4.5)
  assert.equal(state.thresholdCrossing, true)
  assert.equal(state.sustainedCrossing, true)
  assert.equal(state.firstAlarmStep, 2)

  // Missing flow reading (null) pauses positive accumulation and never treats null as 0
  state = advanceZoneCusum(state, { step: 3, residualLps: null, mu0: 0, sigma0: 0.06, config: cfg })
  assert.equal(state.cusum, 4.5)
  assert.equal(state.standardizedResidual, null)

  // Two consecutive missed flow intervals reset CUSUM
  state = advanceZoneCusum(state, { step: 4, residualLps: null, mu0: 0, sigma0: 0.06, config: cfg })
  assert.equal(state.cusum, 0)
  assert.equal(state.gapResetCount, 1)

  // Rebuild CUSUM then verify decay when residuals return to 0
  let decState = createZoneCusumState('CTR', 'fixture')
  decState = advanceZoneCusum(decState, { step: 0, residualLps: 0.18, mu0: 0, sigma0: 0.06, config: cfg }) // Z=3 -> 2.5
  assert.equal(decState.cusum, 2.5)
  decState = advanceZoneCusum(decState, { step: 1, residualLps: 0, mu0: 0, sigma0: 0.06, config: cfg }) // Z=0 -> 2.0
  assert.equal(decState.cusum, 2.0)

  // Step gap >= 2 steps resets CUSUM
  decState = advanceZoneCusum(decState, { step: 4, residualLps: 0.12, mu0: 0, sigma0: 0.06, config: cfg })
  assert.equal(decState.gapResetApplied, true)
  assert.equal(decState.cusum, 1.5)
})

test('causal leave-one-out demand adjustment tracks common scaling and isolates target zone leak', () => {
  const zoneExpected = new Map(ZONES.map(z => [z, 1.2]))
  // Common 1.15x demand surge across 8 peers, while zone NE has 1.15x + 0.18 L/s leak = 1.56 L/s
  const zoneObserved = new Map(ZONES.map(z => [z, z === 'NE' ? 1.56 : 1.38]))
  const adj = computeCausalAdjustedBaseline({
    zoneObservedFlow: zoneObserved,
    zoneExpectedFlow: zoneExpected,
    sigmaFlowBaseLps: 0.06,
  })
  // Target NE sees factor = 1.15 from peers, adjusted expected = 1.38, leaving exact +0.18 L/s leak unabsorbed
  assert.equal(adj.get('NE').adjusted, true)
  assert.equal(adj.get('NE').factor, 1.15)
  assert.equal(adj.get('NE').adjustedExpectedFlowLps, 1.38)
  assert.ok(Math.abs(zoneObserved.get('NE') - adj.get('NE').adjustedExpectedFlowLps - 0.18) < 1e-6)
  // Healthy peer zones see factor ~1.15 (median of 7 at 1.15 + NE at 1.30 = 1.15)
  assert.equal(adj.get('CTR').factor, 1.15)
})

test('end-to-end deterministic run checks: normal, common scaling, sustained drift, spikes, missing sensors, rewind, duplicates, and causality', () => {
  const baseline = makeSyntheticCityBaseline(13, 1.2, 45.0)

  // 1. Common demand scaling (1.06x across all 9 zones) remains Normal
  const commonScaled = baseline.map(r => ({
    run: 'fx-common',
    step: r.step,
    sensors: Object.fromEntries(
      Object.entries(r.sensors).map(([k, v]) => [k, k.endsWith('-Q0') ? Number((v * 1.06).toFixed(4)) : v])
    ),
  }))
  const resCommon = analyzeTelemetryRun({ history: commonScaled, reference: baseline })
  assert.equal(resCommon.status, 'Normal')
  assert.equal(resCommon.baselineAdjustment.applied, true)
  assert.equal(resCommon.statisticalEvidence.cusumValue, 0)

  // 2. Sustained +0.15 L/s shift in zone SE accumulates CUSUM > 4.0 cleanly
  const sustainedSe = baseline.map(r => ({
    run: 'fx-sustained',
    step: r.step,
    sensors: {
      ...r.sensors,
      ...(r.step >= 3 ? { 'BLR-SE-Q0': r.sensors['BLR-SE-Q0'] + 0.15 } : {}),
    },
  }))
  const resSe = analyzeTelemetryRun({ history: sustainedSe, reference: baseline })
  assert.equal(resSe.status, 'Suspected leak')
  assert.equal(resSe.zone, 'SE')
  assert.ok(resSe.statisticalEvidence.cusumValue > 4.0)
  assert.ok(resSe.statisticalEvidence.cusumFirstAlarmStep >= 5)

  // 3. Single extreme spike at step 4 (+1.0 L/s) must NOT become confirmed physical leak on 1 step
  const singleSpike = baseline.slice(0, 5).map(r => ({
    run: 'fx-spike-1',
    step: r.step,
    sensors: {
      ...r.sensors,
      ...(r.step === 4 ? { 'BLR-NW-Q0': r.sensors['BLR-NW-Q0'] + 1.0 } : {}),
    },
  }))
  const resSpike = analyzeTelemetryRun({ history: singleSpike, reference: baseline })
  assert.equal(resSpike.status, 'Review needed')
  assert.equal(resSpike.statisticalEvidence.cusumThresholdCrossing, true)
  assert.equal(resSpike.statisticalEvidence.cusumSustainedCrossing, false)

  // 4. Offline pressure sensor in CTR does not disable detection in NE or CTR
  const offlineCtrWithLeakNe = sustainedSe.map(r => ({
    run: 'fx-offline-p',
    step: r.step,
    sensors: {
      ...r.sensors,
      ...(r.step >= 2 && r.step <= 8 ? { 'BLR-CTR-P2': null } : {}),
    },
  }))
  const resOfflineP = analyzeTelemetryRun({ history: offlineCtrWithLeakNe, reference: baseline })
  assert.equal(resOfflineP.status, 'Suspected leak')
  assert.equal(resOfflineP.zone, 'SE')

  // 5. Missing flow sensor in CTR disables CTR accumulation cleanly without affecting other zones
  const missingFlowCtr = baseline.map(r => ({
    run: 'fx-missing-q',
    step: r.step,
    sensors: {
      ...r.sensors,
      'BLR-CTR-Q0': null,
      ...(r.step >= 3 ? { 'BLR-S-Q0': r.sensors['BLR-S-Q0'] + 0.15 } : {}),
    },
  }))
  const resMissingQ = analyzeTelemetryRun({ history: missingFlowCtr, reference: baseline })
  assert.equal(resMissingQ.cusum.CTR.cusum, 0)
  assert.equal(resMissingQ.status, 'Suspected leak')
  assert.equal(resMissingQ.zone, 'S')

  // 6. Replay rewind & reset + duplicate samples
  const withDupAndOutOfOrder = [sustainedSe[6], sustainedSe[4], sustainedSe[5], ...sustainedSe.slice(0, 7), sustainedSe[4]]
  const resDup = analyzeTelemetryRun({ history: withDupAndOutOfOrder, reference: baseline })
  const resRewindClean = analyzeTelemetryRun({ history: sustainedSe.slice(0, 7), reference: baseline })
  assert.equal(resDup.duplicateCount, 4)
  assert.equal(resDup.statisticalEvidence.cusumValue, resRewindClean.statisticalEvidence.cusumValue)

  const resetRes = analyzeTelemetryRun({ history: sustainedSe.slice(0, 1), reference: baseline })
  assert.equal(resetRes.status, 'Normal')
  assert.equal(resetRes.statisticalEvidence.cusumValue, 0)

  // 7. Strict causality: future steps 7..12 must never alter step 6 diagnostics
  const truncatedAt6 = analyzeTelemetryRun({ history: baseline.slice(0, 7), reference: baseline })
  const futureCorrupted = baseline.map(r => ({
    run: 'fx-causal',
    step: r.step,
    sensors: {
      ...r.sensors,
      ...(r.step >= 7 ? { 'BLR-N-Q0': r.sensors['BLR-N-Q0'] + 2.5 } : {}),
    },
  }))
  const fullFuture = analyzeTelemetryRun({ history: futureCorrupted, reference: baseline })
  assert.deepEqual(fullFuture.stepDiagnostics[6].zoneStats.N, truncatedAt6.stepDiagnostics[6].zoneStats.N)
})

test('V2 fixes: heterogeneous-zone LOO SE, spike collapse guard, and non-sticky Normal recovery', () => {
  // 1. Small-zone noise variability (W = 0.52 L/s) must NOT inflate large-zone (CTR = 2.04 L/s) uncertainty 2-3x
  const hetExp = new Map([
    ['CTR', 2.04], ['N', 1.25], ['NE', 1.15], ['E', 1.18], ['SE', 0.95],
    ['S', 1.51], ['SW', 0.98], ['W', 0.52], ['NW', 1.18],
  ])
  const hetObs = new Map([
    ['CTR', 2.04], ['N', 1.22], ['NE', 1.20], ['E', 1.12], ['SE', 1.00],
    ['S', 1.48], ['SW', 0.93], ['W', 0.58], ['NW', 1.15], // normal ~0.05-0.06 L/s jitter across all zones
  ])
  const hetAdj = computeCausalAdjustedBaseline({
    zoneObservedFlow: hetObs,
    zoneExpectedFlow: hetExp,
    sigmaFlowBaseLps: 0.06,
  })
  const ctrAdj = hetAdj.get('CTR')
  assert.ok(ctrAdj.adjustmentSigmaLps < 0.08, `CTR adjustment SE should stay proportional (<0.08), got ${ctrAdj.adjustmentSigmaLps}`)

  // 2. Two-step large demand spike followed by recovery collapse (+0.38, +0.38, +0.05) must stay Review needed -> Normal
  const base = makeSyntheticCityBaseline(13, 1.4, 45.0)
  const twoStepSpike = base.map(r => ({
    run: 'fx-2step-spike-collapse',
    step: r.step,
    sensors: {
      ...r.sensors,
      ...(r.step === 4 || r.step === 5 ? { 'BLR-S-Q0': r.sensors['BLR-S-Q0'] + 0.38 } : {}),
      ...(r.step === 6 ? { 'BLR-S-Q0': r.sensors['BLR-S-Q0'] + 0.055 } : {}),
    },
  }))
  const spikeRes = analyzeTelemetryRun({ history: twoStepSpike, reference: base })
  assert.equal(spikeRes.status, 'Normal')
  assert.equal(spikeRes.preservedIncidents.length, 0)

  // 3. Minor Gaussian jitter (< 2.8 sigma) and below-baseline recovery steps (Z = -1.2) return to Normal cleanly
  const minorJitter = base.map(r => ({
    run: 'fx-minor-jitter',
    step: r.step,
    sensors: {
      ...r.sensors,
      ...(r.step === 3 ? { 'BLR-NE-Q0': r.sensors['BLR-NE-Q0'] + 0.08 } : {}), // ~1.25 sigma jitter
      ...(r.step === 8 ? { 'BLR-E-Q0': r.sensors['BLR-E-Q0'] + 0.25 } : {}), // isolated spike
      ...(r.step === 9 ? { 'BLR-E-Q0': r.sensors['BLR-E-Q0'] - 0.08 } : {}), // below-baseline (-1.25 sigma) recovery step 1
      ...(r.step === 10 ? { 'BLR-E-Q0': r.sensors['BLR-E-Q0'] - 0.06 } : {}), // below-baseline recovery step 2
    },
  }))
  const jitterRes = analyzeTelemetryRun({ history: minorJitter, reference: base })
  assert.equal(jitterRes.status, 'Normal')
  assert.equal(jitterRes.preservedIncidents.length, 0)

  // 4. Short 3-step sudden leak (+0.22 L/s) confirms on step 3 without waiting an extra step
  const short3StepLeak = base.map(r => ({
    run: 'fx-3step-leak',
    step: r.step,
    sensors: {
      ...r.sensors,
      ...(r.step >= 4 && r.step <= 6 ? { 'BLR-NW-Q0': r.sensors['BLR-NW-Q0'] + 0.22 } : {}),
    },
  }))
  const atStep6 = analyzeTelemetryRun({ history: short3StepLeak.slice(0, 7), reference: base })
  assert.equal(atStep6.status, 'Suspected leak')
  assert.equal(atStep6.zone, 'NW')
  assert.equal(atStep6.preservedIncidents[0].firstDetectionStep, 6)

  // 5. Neha's baseline confirmation: prefer normalBaseline over refill-bearing healthyBaseline when digitalTwin provides both
  const nbMock = makeSyntheticCityBaseline(13, 1.2, 45.0)
  const hbMock = nbMock.map(r => ({
    ...r,
    sensors: Object.fromEntries(
      Object.entries(r.sensors).map(([k, v]) => [k, r.step <= 4 && k.endsWith('-Q0') ? Number((v + 0.455).toFixed(4)) : v])
    ),
  }))
  const earlyLeakOnNormal = nbMock.map(r => ({
    run: 'fx-early-normal-baseline',
    step: r.step,
    sensors: {
      ...r.sensors,
      ...(r.step >= 1 && r.step <= 5 ? { 'BLR-CTR-Q0': r.sensors['BLR-CTR-Q0'] + 0.24 } : {}),
    },
  }))
  const earlyRes = analyzeTelemetryRun({
    history: earlyLeakOnNormal.slice(0, 5),
    reference: hbMock,
    digitalTwin: { manifest: { stats: { zones: 9 }, sample_seconds: 300 }, healthyBaseline: hbMock, normalBaseline: nbMock },
  })
  assert.equal(earlyRes.status, 'Suspected leak')
  assert.equal(earlyRes.zone, 'CTR')
  assert.equal(earlyRes.stepDiagnostics[0].expectedFlowLps, Number((1.2 * 9).toFixed(4)))
})
