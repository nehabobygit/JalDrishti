import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_DETECTOR_CONFIG,
  advanceZoneTemporalState,
  analyzeTelemetryRun,
  createZoneCusumState,
  createZoneTemporalState,
} from '../analyticsEngine.js'
import { normalizeAnalysis } from '../analysis.js'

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

function buildRun(baseline, runId, mutator) {
  return baseline.map((row, idx) => {
    const sensors = { ...row.sensors }
    mutator?.(sensors, row.step, idx)
    return { run: runId, step: row.step, sensors }
  })
}

test('Phase 3 unit: causal temporal state transitions and post-recovery CUSUM reset', () => {
  const cusum0 = createZoneCusumState('N', 'provisional')
  const t0 = createZoneTemporalState('N')

  // Step 0 & 1: normal observations -> rolling metrics computed, Normal state
  const r0 = advanceZoneTemporalState(t0, { ...cusum0, step: 0, standardizedResidual: 0.1, validSampleCount: 1 }, {
    step: 0,
    residualLps: 0.006,
    flowExceeded: false,
    pressureExceeded: false,
    zoneAllPressurePresent: true,
    missingFlow: false,
  })
  assert.equal(r0.temporal.internalState, 'Normal')
  assert.equal(r0.temporal.validObservationCount, 1)

  // Step 2: transient spike arrives -> Candidate anomaly (not confirmed)
  const r2 = advanceZoneTemporalState(
    r0.temporal,
    { ...cusum0, step: 2, cusum: 3.1, standardizedResidual: 3.6, validSampleCount: 2, thresholdCrossing: false },
    {
      step: 2,
      residualLps: 0.22,
      flowExceeded: true,
      pressureExceeded: false,
      zoneAllPressurePresent: true,
      missingFlow: false,
    }
  )
  assert.equal(r2.temporal.internalState, 'Candidate anomaly')
  assert.equal(r2.temporal.confirmedLeakActive, false)
  assert.equal(r2.temporal.consecutiveAbnormalCount, 1)

  // Step 3: returns toward baseline -> Temporary consumption pulse, CUSUM damped (0.25x)
  const r3 = advanceZoneTemporalState(
    r2.temporal,
    { ...cusum0, step: 3, cusum: 2.6, standardizedResidual: 0.05, validSampleCount: 3, thresholdCrossing: false },
    {
      step: 3,
      residualLps: 0.003,
      flowExceeded: false,
      pressureExceeded: false,
      zoneAllPressurePresent: true,
      missingFlow: false,
    }
  )
  assert.equal(r3.temporal.internalState, 'Temporary consumption pulse')
  assert.ok(r3.cusum.cusum < 2.6, 'First recovery step must damp accumulated CUSUM')

  // Step 4: second consecutive recovery step -> cleanly Normal and CUSUM reset to 0
  const r4 = advanceZoneTemporalState(
    r3.temporal,
    { ...r3.cusum, step: 4, standardizedResidual: 0.0, validSampleCount: 4, thresholdCrossing: false },
    {
      step: 4,
      residualLps: 0.0,
      flowExceeded: false,
      pressureExceeded: false,
      zoneAllPressurePresent: true,
      missingFlow: false,
    }
  )
  assert.equal(r4.temporal.internalState, 'Normal')
  assert.equal(r4.cusum.cusum, 0)
  assert.equal(r4.temporal.hasUnconfirmedAnomaly, false)
})

test('Phase 3 classification: normal operation, 1-step spike, short multi-step spike, and repeated spaced pulses', () => {
  const baseline = makeBaseline(13)

  // 1. Normal operation across all steps
  for (let end = 1; end <= baseline.length; end += 1) {
    const res = analyzeTelemetryRun({ history: baseline.slice(0, end), reference: baseline })
    assert.equal(res.status, 'Normal')
    assert.equal(res.zone, null)
    assert.equal(res.preservedIncidents.length, 0)
  }

  // 2. Single-step consumption spike -> Review needed at peak, recovers cleanly back to Normal
  const oneStepSpike = buildRun(baseline, 'fx-spike-1', (s, step) => {
    if (step === 4) s['BLR-E-Q0'] += 0.25
  })
  const peak1 = analyzeTelemetryRun({ history: oneStepSpike.slice(0, 5), reference: baseline })
  assert.equal(peak1.status, 'Review needed')
  assert.equal(peak1.temporalClassification.E.internalState, 'Candidate anomaly')

  const after1 = analyzeTelemetryRun({ history: oneStepSpike, reference: baseline })
  assert.equal(after1.status, 'Normal')
  assert.equal(after1.cusum.E.cusum, 0)
  assert.equal(after1.preservedIncidents.length, 0)

  // 3. Short multi-step consumption spike (2 steps) + second later short pulse does NOT accumulate into false leak
  const shortSpikes = buildRun(baseline, 'fx-spike-2x2', (s, step) => {
    if (step === 3 || step === 4) s['BLR-W-Q0'] += 0.22
    if (step === 8 || step === 9) s['BLR-W-Q0'] += 0.22
  })
  const midSpike = analyzeTelemetryRun({ history: shortSpikes.slice(0, 5), reference: baseline })
  assert.equal(midSpike.status, 'Review needed')
  const midRecover = analyzeTelemetryRun({ history: shortSpikes.slice(0, 6), reference: baseline })
  assert.equal(midRecover.status, 'Review needed')
  assert.equal(midRecover.recoveryStatus, 'recovering')
  assert.equal(midRecover.temporalClassification.W.internalState, 'Temporary consumption pulse')

  const endTwoPulses = analyzeTelemetryRun({ history: shortSpikes, reference: baseline })
  assert.notEqual(endTwoPulses.status, 'Suspected leak')
  assert.equal(endTwoPulses.preservedIncidents.length, 0)
  assert.equal(endTwoPulses.status, 'Normal')
})

test('Phase 3 classification: sustained leakage, gradual weak sub-noise shift honesty, refill, common demand, multi-zone ambiguity', () => {
  const baseline = makeBaseline(13)

  // 4. Sustained localized leakage in N (+0.28 L/s from step 4)
  const sustainedN = buildRun(baseline, 'fx-sustained-n', (s, step) => {
    if (step >= 4) {
      s['BLR-N-Q0'] += 0.28
      s['BLR-N-P1'] -= 0.08
    }
  })
  const leakRes = analyzeTelemetryRun({ history: sustainedN, reference: baseline })
  assert.equal(leakRes.status, 'Suspected leak')
  assert.equal(leakRes.zone, 'N')
  assert.equal(leakRes.preservedIncidents.length, 1)
  assert.equal(leakRes.preservedIncidents[0].firstAbnormalStep, 4)
  assert.equal(leakRes.preservedIncidents[0].status, 'active')
  assert.ok(leakRes.persistence.sustainedExcessDurationSec >= 600)
  assert.ok(leakRes.statisticalEvidence.rollingMeanResidualLps > 0.2)

  // 5. Very weak gradual shift below single-step alarm floor (0.025 L/s < k*sigma0 = 0.03 L/s) stays honest Normal (no fabricated precision)
  const veryWeak = buildRun(baseline, 'fx-weak-subnoise', (s, step) => {
    if (step >= 5) s['BLR-SW-Q0'] += 0.025
  })
  const weakRes = analyzeTelemetryRun({ history: veryWeak, reference: baseline })
  assert.equal(weakRes.status, 'Normal')
  assert.equal(weakRes.cusum.SW.thresholdCrossing, false)

  // 6 & 7. Tank refill / synchronized common demand scaling across all zones -> leave-one-out cancels common shift
  const commonDemand = buildRun(baseline, 'fx-common-demand', (s, step) => {
    const scale = step >= 3 && step <= 8 ? 1.18 : 1.0
    for (const z of ZONES) {
      s[`BLR-${z}-Q0`] = Number((s[`BLR-${z}-Q0`] * scale).toFixed(4))
      if (step >= 3 && step <= 8) s[`BLR-${z}-P1`] -= 0.12
    }
  })
  const refillRes = analyzeTelemetryRun({ history: commonDemand, reference: baseline })
  assert.notEqual(refillRes.status, 'Suspected leak')
  assert.equal(refillRes.preservedIncidents.length, 0)

  // 8. Multiple abnormal zones with comparable non-dominant excess flow -> Review needed (multiZoneAmbiguous)
  const multiZone = buildRun(baseline, 'fx-multi-zone', (s, step) => {
    if (step >= 4 && step <= 6) {
      s['BLR-CTR-Q0'] += 0.30
      s['BLR-E-Q0'] += 0.28
      s['BLR-S-Q0'] += 0.27
    }
  })
  const multiAt6 = analyzeTelemetryRun({ history: multiZone.slice(0, 7), reference: baseline })
  assert.equal(multiAt6.status, 'Review needed')
  assert.equal(multiAt6.latestResiduals.multiZoneAmbiguous, true)
})

test('Phase 3 sensor coverage, recovery after leak, completed incident preservation, normalizeAnalysis, rewind, reset, and no label dependency', () => {
  const baseline = makeBaseline(13)

  // 9. Missing pressure sensor in SW does not break SW detection or trigger false alarms
  const missingP = buildRun(baseline, 'fx-missing-p', (s, step) => {
    s['BLR-SW-P2'] = null
    if (step >= 4) s['BLR-SW-Q0'] += 0.22
  })
  const missingPRes = analyzeTelemetryRun({ history: missingP, reference: baseline })
  assert.equal(missingPRes.status, 'Suspected leak')
  assert.equal(missingPRes.zone, 'SW')
  assert.ok(missingPRes.missingChannels.includes('BLR-SW-P2'))

  // 10. All flow sensors offline -> Insufficient evidence at run level
  const allFlowMissing = buildRun(baseline, 'fx-all-q-missing', s => {
    for (const z of ZONES) s[`BLR-${z}-Q0`] = null
  })
  const noFlowRes = analyzeTelemetryRun({ history: allFlowMissing, reference: baseline })
  assert.equal(noFlowRes.status, 'Insufficient evidence')

  // Partial missing flow in SE only -> SE marks Insufficient evidence without blocking S detection
  const partialFlowMissing = buildRun(baseline, 'fx-se-q-missing', (s, step) => {
    s['BLR-SE-Q0'] = null
    if (step >= 4) s['BLR-S-Q0'] += 0.22
  })
  const partialQRes = analyzeTelemetryRun({ history: partialFlowMissing, reference: baseline })
  assert.equal(partialQRes.temporalClassification.SE.internalState, 'Insufficient evidence')
  assert.equal(partialQRes.status, 'Suspected leak')
  assert.equal(partialQRes.zone, 'S')

  // 11, 12 & 13. Confirmed leak in E during steps 3..7, then recovers cleanly steps 8..12 -> Completed incident preserved
  const isolatedEpisode = buildRun(baseline, 'fx-recovered-leak', (s, step) => {
    if (step >= 3 && step <= 7) {
      s['BLR-E-Q0'] += 0.25
    }
  })

  // Step 8 (1 step back to baseline): still recovering, leak episode active
  const atRecover1 = analyzeTelemetryRun({ history: isolatedEpisode.slice(0, 9), reference: baseline })
  assert.equal(atRecover1.status, 'Suspected leak')
  assert.equal(atRecover1.recoveryStatus, 'recovering')

  // Step 10 (>= 2 recovery steps back at baseline): Completed incident preserved in Review needed & incidents
  const atCompleted = analyzeTelemetryRun({ history: isolatedEpisode, reference: baseline })
  assert.equal(atCompleted.status, 'Review needed')
  assert.equal(atCompleted.recoveryStatus, 'recovered')
  assert.equal(atCompleted.preservedIncidents.length, 1)
  const inc = atCompleted.preservedIncidents[0]
  assert.equal(inc.zone, 'E')
  assert.equal(inc.status, 'recovered')
  assert.equal(inc.firstAbnormalStep, 3)
  assert.equal(inc.lastAbnormalStep, 7)
  assert.ok(inc.firstDetectionStep >= 5 && inc.firstDetectionStep <= 7)
  assert.equal(inc.recoveryStep, 9)
  assert.ok(inc.lossLitres > 0)

  const normCompleted = normalizeAnalysis(atCompleted)
  assert.equal(normCompleted.status, 'Review needed')
  assert.equal(normCompleted.recoveryStatus, 'recovered')
  assert.equal(normCompleted.preservedIncidents.length, 1)
  assert.equal(normCompleted.incidents[0].status, 'recovered')
  assert.equal(normCompleted.incidents[0].recoveryStep, 9)

  // 14. Duplicate observations do not double count loss or incident history
  const withDup = [...isolatedEpisode, isolatedEpisode[5], isolatedEpisode[5], isolatedEpisode[10]]
  const dupRes = analyzeTelemetryRun({ history: withDup, reference: baseline })
  assert.equal(dupRes.duplicateCount, 3)
  assert.equal(dupRes.preservedIncidents[0].lossLitres, inc.lossLitres)

  // 15 & 16. Replay rewind before leak onset & reset to step 0 clear preserved incident history
  const rewindPreOnset = analyzeTelemetryRun({ history: isolatedEpisode.slice(0, 3), reference: baseline })
  assert.equal(rewindPreOnset.status, 'Normal')
  assert.equal(rewindPreOnset.preservedIncidents.length, 0)

  const resetStep0 = analyzeTelemetryRun({ history: isolatedEpisode.slice(0, 1), reference: baseline })
  assert.equal(resetStep0.status, 'Normal')
  assert.equal(resetStep0.preservedIncidents.length, 0)
  assert.equal(resetStep0.statisticalEvidence.cusumValue, 0)

  // 17. Strict causality: future steps cannot affect step 5 output
  const prefix5 = analyzeTelemetryRun({ history: isolatedEpisode.slice(0, 6), reference: baseline })
  assert.deepEqual(atCompleted.stepDiagnostics[5].zoneStats.E, prefix5.stepDiagnostics[5].zoneStats.E)

  // 18. No hidden-label dependency: misleading run names must give identical outputs
  const renamedA = buildRun(baseline, 'normal', (s, step) => {
    if (step >= 3 && step <= 7) s['BLR-E-Q0'] += 0.25
  })
  const renamedB = buildRun(baseline, 'city-CTR-sudden', (s, step) => {
    if (step >= 3 && step <= 7) s['BLR-E-Q0'] += 0.25
  })
  const resA = analyzeTelemetryRun({ history: renamedA, reference: baseline })
  const resB = analyzeTelemetryRun({ history: renamedB, reference: baseline })
  assert.equal(resA.status, resB.status)
  assert.equal(resA.zone, resB.zone)
  assert.equal(resA.cusum.E.cusum, resB.cusum.E.cusum)
  assert.equal(resA.preservedIncidents[0].lossLitres, resB.preservedIncidents[0].lossLitres)
  assert.equal(resA.preservedIncidents[0].recoveryStep, resB.preservedIncidents[0].recoveryStep)
})
