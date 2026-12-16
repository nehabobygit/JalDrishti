import test from 'node:test'
import assert from 'node:assert/strict'

import { analyzeTelemetryRun } from '../analyticsEngine.js'
import { normalizeAnalysis } from '../analysis.js'
import { matchPressureSignature } from '../digitalTwinAdapter.js'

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

function makeSyntheticSignatures(steps = 13) {
  const byStep = new Map()
  for (let step = 0; step < steps; step++) {
    const cands = []
    for (const z of ZONES) {
      // Node J2 and J4 in each zone (make CTR distinguishable, NE identical pair)
      for (const nodeSuffix of ['J2', 'J4']) {
        const residuals = {}
        for (const zz of ZONES) {
          residuals[`BLR-${zz}-Q0`] = 0
          residuals[`BLR-${zz}-P1`] = 0
          residuals[`BLR-${zz}-P2`] = 0
          residuals[`BLR-${zz}-P3`] = 0
        }
        residuals[`BLR-${z}-Q0`] = z === 'CTR' && nodeSuffix === 'J2' ? 0.30 : 0.24
        if (z === 'NE') {
          // Identical signatures for BLR-NE-J2 and BLR-NE-J4
          residuals['BLR-NE-P1'] = 0.015
          residuals['BLR-NE-P2'] = 0.012
          residuals['BLR-NE-P3'] = 0.010
        } else {
          residuals[`BLR-${z}-P1`] = nodeSuffix === 'J2' ? 0.22 : 0.05
          residuals[`BLR-${z}-P2`] = nodeSuffix === 'J2' ? 0.14 : 0.08
          residuals[`BLR-${z}-P3`] = 0.02
        }
        cands.push({
          candidateId: `BLR-${z}-${nodeSuffix}-major`,
          zone: z,
          nodeId: `BLR-${z}-${nodeSuffix}`,
          profile: 'major',
          step,
          leakLps: residuals[`BLR-${z}-Q0`],
          residuals,
        })
      }
    }
    byStep.set(step, cands)
  }
  return byStep
}

function makeCatalog() {
  const map = new Map()
  for (const z of ZONES) {
    map.set(`BLR-${z}-Q0`, { id: `BLR-${z}-Q0`, kind: 'flow', zone: z })
    for (const p of ['P1', 'P2', 'P3']) {
      map.set(`BLR-${z}-${p}`, { id: `BLR-${z}-${p}`, kind: 'pressure', zone: z })
    }
  }
  return map
}

test('Phase 4 matching: exact match, sign convention, units, statistical weighting, noisy observation, missing-sig fairness, and zero-sigma guard', () => {
  const signaturesByStep = makeSyntheticSignatures()
  const sensorCatalog = makeCatalog()
  const ctrJ2 = signaturesByStep.get(6).find(c => c.candidateId === 'BLR-CTR-J2-major')

  // 1 & 2. Exact match & matching positive signs (Q excess > 0, P deficit > 0)
  const exact = matchPressureSignature({
    step: 6,
    observedResiduals: ctrJ2.residuals,
    sensorCatalog,
    signaturesByStep,
  })
  assert.equal(exact.best.candidateId, 'BLR-CTR-J2-major')
  assert.equal(exact.best.zone, 'CTR')
  assert.equal(exact.best.distance, 0)
  assert.equal(exact.localisationState, 'Probable zone')
  assert.ok(exact.healthyDistance > exact.best.distance)

  // Inverted pressure sign breaks close match cleanly
  const wrongSignObs = { ...ctrJ2.residuals, 'BLR-CTR-P1': -0.22, 'BLR-CTR-P2': -0.14 }
  const inverted = matchPressureSignature({
    step: 6,
    observedResiduals: wrongSignObs,
    sensorCatalog,
    signaturesByStep,
  })
  assert.ok(inverted.best.distance > 0.25)

  // 3 & 4. Statistical weighting & different flow (0.06 L/s) vs pressure (0.08 m) units + channelSigmas
  const diffUnitsSig = matchPressureSignature({
    step: 6,
    observedResiduals: { ...ctrJ2.residuals, 'BLR-CTR-Q0': 0.36, 'BLR-CTR-P1': 0.30 },
    channelSigmas: { 'BLR-CTR-Q0': 0.06, 'BLR-CTR-P1': 0.08 },
    sensorCatalog,
    signaturesByStep,
  })
  assert.equal(diffUnitsSig.best.zone, 'CTR')
  assert.ok(diffUnitsSig.best.dFlow > 0 && diffUnitsSig.best.dPressure > 0)

  // Candidate with missing signature column is never unfairly favoured over complete candidates
  const partialByStep = new Map(signaturesByStep)
  partialByStep.set(
    6,
    signaturesByStep.get(6).map(c =>
      c.candidateId === 'BLR-S-J4-major'
        ? {
            ...c,
            residuals: Object.fromEntries(
              Object.entries(c.residuals).filter(([k]) => k !== 'BLR-CTR-Q0')
            ),
          }
        : c
    )
  )
  const fairMatch = matchPressureSignature({
    step: 6,
    observedResiduals: ctrJ2.residuals,
    sensorCatalog,
    signaturesByStep: partialByStep,
  })
  assert.equal(fairMatch.best.candidateId, 'BLR-CTR-J2-major')

  // 5. Known candidate with bounded realistic noise still matches target zone
  const noisyObs = { ...ctrJ2.residuals }
  noisyObs['BLR-CTR-Q0'] += 0.04
  noisyObs['BLR-CTR-P1'] -= 0.03
  noisyObs['BLR-N-Q0'] -= 0.02
  const noisyMatch = matchPressureSignature({
    step: 6,
    observedResiduals: noisyObs,
    sensorCatalog,
    signaturesByStep,
  })
  assert.equal(noisyMatch.best.zone, 'CTR')

  // 13. Zero uncertainty protection (sigma = 0 never causes NaN / Infinity)
  const zeroSig = matchPressureSignature({
    step: 6,
    observedResiduals: noisyObs,
    channelSigmas: { 'BLR-CTR-Q0': 0, 'BLR-CTR-P1': 0 },
    flowNoiseSdLps: 0,
    pressureNoiseSdM: 0,
    sensorCatalog,
    signaturesByStep,
  })
  assert.ok(Number.isFinite(zeroSig.best.distance))
  assert.equal(zeroSig.best.zone, 'CTR')
})

test('Phase 4 uncertainty & missing sensors: identical junctions, ambiguous zones, missing/offline channels, invalid numbers, complete outage', () => {
  const signaturesByStep = makeSyntheticSignatures()
  const sensorCatalog = makeCatalog()

  // 6. Identical candidate signatures inside NE -> junctionAmbiguous = true while zone is Probable zone
  const neJ2 = signaturesByStep.get(6).find(c => c.candidateId === 'BLR-NE-J2-major')
  const neMatch = matchPressureSignature({
    step: 6,
    observedResiduals: neJ2.residuals,
    sensorCatalog,
    signaturesByStep,
  })
  assert.equal(neMatch.best.zone, 'NE')
  assert.equal(neMatch.junctionAmbiguous, true)
  assert.equal(neMatch.junctionMargin, 0)
  assert.equal(neMatch.localisationState, 'Probable zone')

  // 7. Ambiguous competing zones: equal residual split between S and SW -> Ambiguous location
  const ambiguousObs = {}
  for (const z of ZONES) {
    ambiguousObs[`BLR-${z}-Q0`] = z === 'S' ? 0.125 : z === 'SW' ? 0.120 : 0
    ambiguousObs[`BLR-${z}-P1`] = 0
    ambiguousObs[`BLR-${z}-P2`] = 0
    ambiguousObs[`BLR-${z}-P3`] = 0
  }
  const ambigMatch = matchPressureSignature({
    step: 6,
    observedResiduals: ambiguousObs,
    sensorCatalog,
    signaturesByStep,
  })
  assert.equal(ambigMatch.localisationState, 'Ambiguous location')
  assert.ok(['S', 'SW'].includes(ambigMatch.best.zone))

  // 8. One missing pressure sensor (null) excluded safely without breaking match
  const ctrObsMissOneP = { ...signaturesByStep.get(6).find(c => c.candidateId === 'BLR-CTR-J2-major').residuals, 'BLR-CTR-P2': null }
  const missOne = matchPressureSignature({
    step: 6,
    observedResiduals: ctrObsMissOneP,
    sensorCatalog,
    signaturesByStep,
  })
  assert.equal(missOne.best.zone, 'CTR')
  assert.ok(missOne.missingObservedChannels.includes('BLR-CTR-P2'))
  assert.equal(missOne.usableSensorCount, 35)

  // 9. All zone pressure sensors offline in CTR -> CTR still matched via flow, but junctionAmbiguous = true
  const ctrNoP = {
    ...ctrObsMissOneP,
    'BLR-CTR-P1': null,
    'BLR-CTR-P2': null,
    'BLR-CTR-P3': null,
  }
  const missZoneP = matchPressureSignature({
    step: 6,
    observedResiduals: ctrNoP,
    sensorCatalog,
    signaturesByStep,
  })
  assert.equal(missZoneP.best.zone, 'CTR')
  assert.equal(missZoneP.bestZonePressureCount, 0)
  assert.equal(missZoneP.junctionAmbiguous, true)

  // 10. Missing inlet flow (BLR-W-Q0 = null) with intact pressure pattern still localizes W cleanly via pressure
  const wObs = { ...signaturesByStep.get(6).find(c => c.candidateId === 'BLR-W-J2-major').residuals, 'BLR-W-Q0': null }
  const missQ = matchPressureSignature({
    step: 6,
    observedResiduals: wObs,
    sensorCatalog,
    signaturesByStep,
  })
  assert.equal(missQ.best.zone, 'W')

  // Single isolated pressure sensor only across network -> Insufficient evidence
  const singlePOnly = matchPressureSignature({
    step: 6,
    observedResiduals: { 'BLR-W-P1': 0.22 },
    sensorCatalog,
    signaturesByStep,
  })
  assert.equal(singlePOnly.localisationState, 'Insufficient evidence')

  // 11 & 12. Complete sensor unavailability and invalid values (NaN / Infinity)
  const invalidOnly = matchPressureSignature({
    step: 6,
    observedResiduals: { 'BLR-CTR-Q0': NaN, 'BLR-CTR-P1': null, 'BLR-CTR-P2': Infinity },
    sensorCatalog,
    signaturesByStep,
  })
  assert.equal(invalidOnly, null)
})

test('Phase 4 end-to-end integration: Normal, recovery, incident preservation, reset, rewind, causality, and no hidden label dependency', () => {
  const baseline = makeBaseline(13)
  const signaturesByStep = makeSyntheticSignatures(13)
  const fakeTwin = {
    signaturesByStep,
    modelAssumptions: { flow_noise_sd_lps: 0.06, pressure_noise_sd_m: 0.08 },
    network: {
      sensors: [...makeCatalog().values()],
    },
  }

  // 14. Normal scenario -> no active leak localisation
  const norm = analyzeTelemetryRun({
    history: baseline,
    reference: baseline,
    network: fakeTwin.network,
    digitalTwin: fakeTwin,
  })
  assert.equal(norm.status, 'Normal')
  assert.equal(norm.zone, null)
  assert.equal(norm.localisationState, 'Normal')
  assert.equal(norm.confidence, null)

  // Build episode with leak in CTR steps 3..7 then full recovery steps 8..12
  const episode = baseline.map((row, step) => {
    const s = { ...row.sensors }
    if (step >= 3 && step <= 7) {
      s['BLR-CTR-Q0'] += 0.30
      s['BLR-CTR-P1'] -= 0.22
      s['BLR-CTR-P2'] -= 0.14
      s['BLR-CTR-P3'] -= 0.02
    }
    return { run: 'fx-phase4-episode', step, sensors: s }
  })

  // Active leak at step 7 aggregates compatible causal steps cleanly
  const activeRes = analyzeTelemetryRun({
    history: episode.slice(0, 8),
    reference: baseline,
    network: fakeTwin.network,
    digitalTwin: fakeTwin,
  })
  assert.equal(activeRes.status, 'Suspected leak')
  assert.equal(activeRes.localisationStatus, 'signature_matched')
  assert.equal(activeRes.localisationState, 'Probable zone')
  assert.equal(activeRes.zone, 'CTR')
  assert.equal(activeRes.candidateNode, 'BLR-CTR-J2')
  assert.equal(activeRes.confidence, null)
  assert.ok(activeRes.stepsAggregated.length >= 4)

  // 15 & 16. Recovery & completed incident preserves localisation after flow returns to baseline
  const completedRes = analyzeTelemetryRun({
    history: episode,
    reference: baseline,
    network: fakeTwin.network,
    digitalTwin: fakeTwin,
  })
  assert.equal(completedRes.status, 'Review needed')
  assert.equal(completedRes.recoveryStatus, 'recovered')
  assert.equal(completedRes.localisationStatus, 'signature_matched')
  assert.equal(completedRes.zone, 'CTR')
  assert.equal(completedRes.candidateNode, 'BLR-CTR-J2')
  assert.match(completedRes.localisationReason, /Preserved episode localisation/i)

  const normCompleted = normalizeAnalysis(completedRes)
  assert.equal(normCompleted.localisationStatus, 'signature_matched')
  assert.equal(normCompleted.zone, 'CTR')
  assert.equal(normCompleted.candidateNode, 'BLR-CTR-J2')
  assert.equal(normCompleted.confidence, null)

  // 17 & 18. Scenario reset to step 0 & replay rewind before leak onset clear localisation
  const reset0 = analyzeTelemetryRun({
    history: episode.slice(0, 1),
    reference: baseline,
    network: fakeTwin.network,
    digitalTwin: fakeTwin,
  })
  assert.equal(reset0.status, 'Normal')
  assert.equal(reset0.zone, null)
  assert.equal(reset0.localisationState, 'Normal')

  const rewindPre = analyzeTelemetryRun({
    history: episode.slice(0, 3),
    reference: baseline,
    network: fakeTwin.network,
    digitalTwin: fakeTwin,
  })
  assert.equal(rewindPre.status, 'Normal')
  assert.equal(rewindPre.zone, null)

  // 19. Strict causality: future steps 8..12 must never change step 7 localisation
  const atStep7Causal = analyzeTelemetryRun({
    history: episode.slice(0, 8),
    reference: baseline,
    network: fakeTwin.network,
    digitalTwin: fakeTwin,
  })
  assert.equal(atStep7Causal.zone, activeRes.zone)
  assert.equal(atStep7Causal.bestDistance, activeRes.bestDistance)

  // 20. No hidden label dependency: renaming run to 'normal' or 'city-NW-sudden' leaves localisation identical
  const misleading = episode.map(r => ({ ...r, run: 'city-NW-sudden' }))
  const misleadingRes = analyzeTelemetryRun({
    history: misleading,
    reference: baseline,
    network: fakeTwin.network,
    digitalTwin: fakeTwin,
  })
  assert.equal(misleadingRes.zone, completedRes.zone)
  assert.equal(misleadingRes.candidateId, completedRes.candidateId)
  assert.equal(misleadingRes.bestDistance, completedRes.bestDistance)
  assert.equal(misleadingRes.localisationMarginM, completedRes.localisationMarginM)
})
