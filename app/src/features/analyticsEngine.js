import {
  compareToHistoricalLeakage,
  estimateFinancialImpactInr,
  referenceData,
} from './referenceData.js'
import {
  computeAmbiguousImpactRange,
  computeHydraulicImpact,
  matchPressureSignature,
} from './digitalTwinAdapter.js'

export const STEP_DURATION_SECONDS = 300 // 5 simulated minutes per step
export const ZONES = ['A', 'B', 'C']
export const CHANNELS = ['Q0', 'P1', 'P2', 'P3']

export const DEFAULT_DETECTOR_CONFIG = {
  // Legacy prototype 4-channel IoT defaults
  minFlowThresholdLps: 0.5,
  minPressureThresholdM: 1.0,
  persistenceWindow: 3,
  persistenceRequired: 2,
  minCalibrationSamples: 5,
  uniformSpreadThresholdM: 0.35,
  // Adaptive statistical & CUSUM parameters (documented initial values, not blind-tuned)
  madScaleFactor: 1.4826,
  flowSigmaMultiplier: 3.0, // T_flow = median + kFlow * sigmaFlow
  pressureSigmaMultiplier: 3.0, // T_pressure = median + kPressure * sigmaPressure
  cusumK: 0.45, // V2/V3: targets >= 0.9 sigma0 persistent shifts without triggering on sub-noise 0.025 L/s shifts (Z ~ 0.39)
  cusumH: 4.5, // V3: restored 4.5 decision boundary under un-inflated peer SE to suppress 9-zone random drift FPs
  cusumMinConsecutiveSteps: 3, // Requires >= 3 consecutive positive-drift steps before confirmation
  cusumMaxGapSteps: 2, // Resets accumulator across >= 2 missed steps or consecutive outages
  minPeerZonesForAdjustment: 4, // Minimum valid peer zones for leave-one-out demand ratio
  fallbackFlowNoiseSdLps: 0.06, // Verified from citywide model_assumptions.json
  fallbackPressureNoiseSdM: 0.08, // Verified from citywide model_assumptions.json
  // Phase 3 / V3 temporal classification, spike recovery & incident preservation parameters
  minValidObservations: 2, // Minimum valid causal readings before confirmation
  minSustainedAlarmSteps: 1, // V2/V3: no extra delay step after C > h once streak & spike guards hold
  rollingWindowSteps: 4, // Causal sliding window for rolling mean & residual variability
  candidateAnomalyZThreshold: 2.8, // V2/V3: decouple Review-needed UI trigger from CUSUM slack cusumK
  candidateCusumThreshold: 3.2, // V2/V3: cumulative CUSUM threshold to surface Candidate anomaly for review
  significantDriftZThreshold: 0.85, // V2/V3: minimum Z for consecutive streak steps inside confirmation window
  strongDriftZThreshold: 1.25, // V2/V3: stronger excess threshold separating genuine shifts from 1-step spike neighbors
  minStrongStepsInStreak: 2, // V2/V3: requires >= 2 stronger excess steps within the active drift streak
  highAmplitudeSurgeZThreshold: 3.6, // V3: abrupt >= 3.6 sigma burst sustained for 3 steps indicates possible consumption surge
  highAmplitudeSurgeRequiredSteps: 4, // V3: wait 1 extra step before confirming high-amplitude 3-step consumer demand surges
  spikeCollapsePeakZ: 3.0, // V2/V3: minimum peak Z considered high-amplitude pulse for trailing-edge collapse check
  spikeCollapseFraction: 0.4, // V2/V3: block confirmation if residual collapses below 40% of high-amplitude peak
  recoveryZThreshold: 0.75, // V3: decay CUSUM when Z <= 0.75 sigma so multi-step noise fluctuations decay smoothly without blocking > 0.75 sigma drifts
  recoveryStepsRequired: 2, // Consecutive baseline steps to confirm Recovery & clear unconfirmed spike
  postRecoveryCusumDecay: 0.25, // Immediate damping factor on step 1 of baseline recovery
  simultaneousMultiZoneReviewCount: 3, // >= 3 concurrently excess zones signals ambiguous common disturbance
  // Phase 4 hydraulic localisation uncertainty criteria
  zoneAmbiguityRelativeMargin: 0.05, // < 5% separation with < 0.04 sigma abs gap indicates zone ambiguity
  zoneAmbiguityAbsoluteMargin: 0.04,
  junctionAmbiguityRelativeMargin: 0.05,
  junctionAmbiguityAbsoluteMargin: 0.05,
  // Phase 5 configurable prioritisation weights & comparison window (must sum to 1.0)
  priorityLossWeight: 0.6,
  priorityImpactWeight: 0.4,
  comparisonWindowStartStep: 4,
  comparisonWindowEndStep: 9,
  // Baseline selection: prefer refill-free normalBaseline over steps 0..4 refill-bearing healthyBaseline
  useNormalBaselineForCitywide: true,
}

function isValidNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isFiniteReal(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function isValidZoneId(zone) {
  return typeof zone === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/.test(zone)
}

function parseSensorMeta(sensorId, catalog) {
  if (catalog?.has?.(sensorId)) return catalog.get(sensorId)
  const parts = String(sensorId).split('-')
  if (parts.length >= 3) {
    const legacyId = parts.at(-1)
    const zone = parts.slice(1, -1).join('-')
    return {
      id: sensorId,
      zone,
      legacyId,
      kind: legacyId === 'Q0' ? 'flow' : 'pressure',
    }
  }
  return {
    id: sensorId,
    zone: sensorId === 'Q0' ? '' : sensorId.slice(1),
    legacyId: sensorId,
    kind: sensorId === 'Q0' ? 'flow' : 'pressure',
  }
}

function buildSensorCatalog(digitalTwin, network) {
  const catalog = new Map()
  if (digitalTwin?.manifest?.sensors) {
    for (const [id, spec] of Object.entries(digitalTwin.manifest.sensors)) {
      catalog.set(id, {
        id,
        zone: spec.zone || '',
        legacyId: spec.legacy_id || id.split('-').at(-1),
        kind: spec.kind || (spec.legacy_id === 'Q0' ? 'flow' : 'pressure'),
      })
    }
  }
  if (!catalog.size && Array.isArray(network?.sensors)) {
    for (const s of network.sensors) {
      catalog.set(s.id, {
        id: s.id,
        zone: s.zone || '',
        legacyId: s.legacyId || (s.id.includes('-') ? s.id.split('-').at(-1) : s.id),
        kind: s.kind || (s.id === 'Q0' || s.id.endsWith('-Q0') ? 'flow' : 'pressure'),
      })
    }
  }
  return catalog
}

export function mean(values) {
  const finite = Array.isArray(values) ? values.filter(isFiniteReal) : []
  return finite.length ? finite.reduce((acc, v) => acc + v, 0) / finite.length : 0
}

export function stdDev(values) {
  const finite = Array.isArray(values) ? values.filter(isFiniteReal) : []
  if (finite.length < 2) return 0
  const m = mean(finite)
  const variance = finite.reduce((acc, v) => acc + (v - m) ** 2, 0) / finite.length
  return Math.sqrt(variance)
}

export function sampleStdDev(values) {
  const finite = Array.isArray(values) ? values.filter(isFiniteReal) : []
  if (finite.length < 2) return null
  const m = mean(finite)
  const variance = finite.reduce((acc, v) => acc + (v - m) ** 2, 0) / (finite.length - 1)
  return Math.sqrt(variance)
}

export function median(values) {
  const finite = Array.isArray(values) ? values.filter(isFiniteReal) : []
  if (!finite.length) return null
  const sorted = [...finite].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export function medianAbsoluteDeviation(values) {
  const finite = Array.isArray(values) ? values.filter(isFiniteReal) : []
  if (!finite.length) return { median: null, mad: null, count: 0 }
  const med = median(finite)
  const deviations = finite.map(v => Math.abs(v - med))
  return {
    median: med,
    mad: median(deviations),
    count: finite.length,
  }
}

export function robustStdDev(values, fallbackSigma = null, madScale = DEFAULT_DETECTOR_CONFIG.madScaleFactor) {
  const { median: med, mad, count } = medianAbsoluteDeviation(values)
  const sd = sampleStdDev(values)
  const rawRobust = mad !== null ? madScale * mad : null
  const zeroVariance = count < 2 || ((rawRobust === 0 || rawRobust === null) && (sd === 0 || sd === null))
  let effectiveSigma = null
  if (rawRobust !== null && rawRobust > 0) {
    effectiveSigma = rawRobust
  } else if (sd !== null && sd > 0) {
    effectiveSigma = sd
  } else if (fallbackSigma !== null && Number.isFinite(fallbackSigma) && fallbackSigma > 0) {
    effectiveSigma = fallbackSigma
  }
  return {
    median: med,
    mad,
    robustSigma: rawRobust,
    sampleStdDev: sd,
    effectiveSigma,
    zeroVariance,
    count,
  }
}

export function standardizedResidual(residual, mu0 = 0, sigma0 = 1, minSigma = 1e-6) {
  if (!isFiniteReal(residual) || !isFiniteReal(mu0) || !isFiniteReal(sigma0) || sigma0 < 0) return null
  const denom = Math.max(sigma0, minSigma)
  if (denom <= 0) return null
  return (residual - mu0) / denom
}

/**
 * Deduplicate and validate incoming telemetry samples for a single active run.
 * Preserves null channels while rejecting invalid numbers or negative steps.
 * Supports both native multi-zone ({ run, step, sensors }) and legacy 4-channel ({ run, step, flow_lps, head_m }).
 */
export function prepareRunSamples(history) {
  if (!Array.isArray(history) || !history.length) {
    return { run: null, samples: [], duplicateCount: 0, invalidCount: 0 }
  }
  const activeRun = history.at(-1)?.run
  if (typeof activeRun !== 'string' || !activeRun) {
    return { run: null, samples: [], duplicateCount: 0, invalidCount: history.length }
  }

  const byStep = new Map()
  let duplicateCount = 0
  let invalidCount = 0

  for (const row of history) {
    if (!row || row.run !== activeRun) continue
    const step = row.step
    if (!Number.isSafeInteger(step) || step < 0) {
      invalidCount++
      continue
    }

    if (row.sensors && typeof row.sensors === 'object' && !Array.isArray(row.sensors)) {
      const entries = Object.entries(row.sensors)
      if (!entries.length) {
        invalidCount++
        continue
      }
      const cleanSensors = {}
      let invalidSensor = false
      for (const [id, v] of entries) {
        if (!id) {
          invalidSensor = true
          break
        }
        if (v === null) {
          cleanSensors[id] = null
        } else if (isValidNumber(v)) {
          cleanSensors[id] = v
        } else {
          invalidSensor = true
          break
        }
      }
      if (invalidSensor) {
        invalidCount++
        continue
      }
      if (byStep.has(step)) {
        duplicateCount++
        continue
      }
      byStep.set(step, { run: activeRun, step, sensors: cleanSensors })
      continue
    }

    if (!Array.isArray(row.head_m) || row.head_m.length !== 3) {
      invalidCount++
      continue
    }
    const flow = row.flow_lps === null ? null : isValidNumber(row.flow_lps) ? row.flow_lps : NaN
    const heads = row.head_m.map(v => (v === null ? null : isValidNumber(v) ? v : NaN))
    if (Number.isNaN(flow) || heads.some(Number.isNaN)) {
      invalidCount++
      continue
    }
    if (byStep.has(step)) {
      duplicateCount++
      continue
    }
    byStep.set(step, { run: activeRun, step, flow_lps: flow, head_m: heads })
  }

  const samples = [...byStep.values()].sort((a, b) => a.step - b.step)
  return { run: activeRun, samples, duplicateCount, invalidCount }
}

function extractCalibrationSamples(healthyResiduals) {
  const flowSamples = []
  const pressureSamples = []
  const flowByChannel = new Map()
  const pressureByChannel = new Map()
  if (!Array.isArray(healthyResiduals)) {
    return { flowSamples, pressureSamples, flowByChannel, pressureByChannel }
  }
  for (const r of healthyResiduals) {
    if (!r || typeof r !== 'object') continue
    if (isFiniteReal(r.flowResidualLps)) flowSamples.push(r.flowResidualLps)
    if (Array.isArray(r.pressureDeficitsM)) {
      r.pressureDeficitsM.forEach((v, idx) => {
        if (isFiniteReal(v)) {
          pressureSamples.push(v)
          const ch = CHANNELS[idx + 1]
          if (!pressureByChannel.has(ch)) pressureByChannel.set(ch, [])
          pressureByChannel.get(ch).push(v)
        }
      })
    }
    if (r.sensorResiduals && typeof r.sensorResiduals === 'object') {
      for (const [id, v] of Object.entries(r.sensorResiduals)) {
        if (!isFiniteReal(v)) continue
        const isFlow = id === 'Q0' || id.endsWith('-Q0')
        if (isFlow) {
          flowSamples.push(v)
          if (!flowByChannel.has(id)) flowByChannel.set(id, [])
          flowByChannel.get(id).push(v)
        } else {
          pressureSamples.push(v)
          if (!pressureByChannel.has(id)) pressureByChannel.set(id, [])
          pressureByChannel.get(id).push(v)
        }
      }
    }
  }
  return { flowSamples, pressureSamples, flowByChannel, pressureByChannel }
}

/**
 * Calibrate adaptive flow and pressure residual thresholds using signed healthy
 * residuals (median + k * robustSigma). Falls back explicitly to documented
 * simulator noise assumptions (citywide) or legacy IoT prototype defaults when
 * empirical noisy healthy residuals are unavailable.
 */
export function calibrateThresholds(
  reference,
  config = DEFAULT_DETECTOR_CONFIG,
  healthyResiduals = null,
  options = {}
) {
  const cfg = { ...DEFAULT_DETECTOR_CONFIG, ...config }
  const digitalTwin = options.digitalTwin ?? null
  const isCitywide = Boolean(
    options.isCitywide ||
      digitalTwin?.manifest?.stats?.zones > 1 ||
      (Array.isArray(reference) && reference.some(r => r && r.sensors))
  )
  const simFlowSd = digitalTwin?.modelAssumptions?.flow_noise_sd_lps ?? cfg.fallbackFlowNoiseSdLps
  const simPressureSd = digitalTwin?.modelAssumptions?.pressure_noise_sd_m ?? cfg.fallbackPressureNoiseSdM

  const { flowSamples, pressureSamples, flowByChannel, pressureByChannel } =
    extractCalibrationSamples(healthyResiduals)

  const flowStats = robustStdDev(flowSamples, null, cfg.madScaleFactor)
  const pressureStats = robustStdDev(pressureSamples, null, cfg.madScaleFactor)

  const hasEmpiricalFlow = flowSamples.length >= cfg.minCalibrationSamples && flowStats.effectiveSigma > 0
  const hasEmpiricalPressure =
    pressureSamples.length >= cfg.minCalibrationSamples && pressureStats.effectiveSigma > 0

  if (hasEmpiricalFlow) {
    const sigmaFlow = flowStats.effectiveSigma
    const sigmaPressure = hasEmpiricalPressure
      ? pressureStats.effectiveSigma
      : isCitywide
        ? simPressureSd
        : cfg.minPressureThresholdM / cfg.pressureSigmaMultiplier
    const medianFlow = flowStats.median ?? 0
    const medianPressure = hasEmpiricalPressure ? (pressureStats.median ?? 0) : 0
    const rawFlowT = Math.max(1e-4, medianFlow + cfg.flowSigmaMultiplier * sigmaFlow)
    const rawPressT = Math.max(1e-4, medianPressure + cfg.pressureSigmaMultiplier * sigmaPressure)
    const applyLegacyClamp = Boolean(options.legacyClamp)

    const channelThresholds = {}
    for (const [id, vals] of flowByChannel.entries()) {
      const st = robustStdDev(vals, sigmaFlow, cfg.madScaleFactor)
      if (vals.length >= cfg.minCalibrationSamples && st.effectiveSigma > 0) {
        channelThresholds[id] = {
          kind: 'flow',
          median: Number((st.median ?? 0).toFixed(4)),
          mad: st.mad !== null ? Number(st.mad.toFixed(4)) : null,
          sigma: Number(st.effectiveSigma.toFixed(4)),
          threshold: Number(Math.max(1e-4, (st.median ?? 0) + cfg.flowSigmaMultiplier * st.effectiveSigma).toFixed(4)),
          sampleCount: vals.length,
        }
      }
    }
    for (const [id, vals] of pressureByChannel.entries()) {
      const st = robustStdDev(vals, sigmaPressure, cfg.madScaleFactor)
      if (vals.length >= cfg.minCalibrationSamples && st.effectiveSigma > 0) {
        channelThresholds[id] = {
          kind: 'pressure',
          median: Number((st.median ?? 0).toFixed(4)),
          mad: st.mad !== null ? Number(st.mad.toFixed(4)) : null,
          sigma: Number(st.effectiveSigma.toFixed(4)),
          threshold: Number(Math.max(1e-4, (st.median ?? 0) + cfg.pressureSigmaMultiplier * st.effectiveSigma).toFixed(4)),
          sampleCount: vals.length,
        }
      }
    }

    return {
      mode: 'calibrated_from_healthy_residuals',
      source: 'Signed empirical healthy residuals (Median + 1.4826 * MAD)',
      sampleCount: flowSamples.length,
      pressureSampleCount: pressureSamples.length,
      medianFlowResidualLps: Number(medianFlow.toFixed(4)),
      madFlowLps: flowStats.mad !== null ? Number(flowStats.mad.toFixed(4)) : null,
      robustSigmaFlowLps: Number(sigmaFlow.toFixed(4)),
      sampleSdFlowLps: flowStats.sampleStdDev !== null ? Number(flowStats.sampleStdDev.toFixed(4)) : null,
      medianPressureDeficitM: Number(medianPressure.toFixed(4)),
      madPressureM: pressureStats.mad !== null ? Number(pressureStats.mad.toFixed(4)) : null,
      robustSigmaPressureM: Number(sigmaPressure.toFixed(4)),
      kFlow: cfg.flowSigmaMultiplier,
      kPressure: cfg.pressureSigmaMultiplier,
      flowThresholdLps: Number(
        (applyLegacyClamp ? Math.max(cfg.minFlowThresholdLps, rawFlowT) : rawFlowT).toFixed(4)
      ),
      pressureThresholdM: Number(
        (applyLegacyClamp ? Math.max(cfg.minPressureThresholdM, rawPressT) : rawPressT).toFixed(4)
      ),
      channelThresholds,
    }
  }

  if (isCitywide) {
    return {
      mode: 'provisional_simulator_noise_assumptions',
      source: 'Simulator noise priors (noiseless healthy_baseline.json cannot calibrate noise variance)',
      sampleCount: flowSamples.length,
      pressureSampleCount: pressureSamples.length,
      medianFlowResidualLps: 0,
      madFlowLps: null,
      robustSigmaFlowLps: simFlowSd,
      sampleSdFlowLps: null,
      medianPressureDeficitM: 0,
      madPressureM: null,
      robustSigmaPressureM: simPressureSd,
      kFlow: cfg.flowSigmaMultiplier,
      kPressure: cfg.pressureSigmaMultiplier,
      flowThresholdLps: Number((cfg.flowSigmaMultiplier * simFlowSd).toFixed(4)),
      pressureThresholdM: Number((cfg.pressureSigmaMultiplier * simPressureSd).toFixed(4)),
      channelThresholds: {},
    }
  }

  return {
    mode: 'prototype_defaults',
    source: 'Legacy 4-channel IoT prototype thresholds',
    sampleCount: flowSamples.length,
    pressureSampleCount: pressureSamples.length,
    medianFlowResidualLps: 0,
    madFlowLps: null,
    robustSigmaFlowLps: null,
    sampleSdFlowLps: null,
    medianPressureDeficitM: 0,
    madPressureM: null,
    robustSigmaPressureM: null,
    kFlow: cfg.flowSigmaMultiplier,
    kPressure: cfg.pressureSigmaMultiplier,
    flowThresholdLps: cfg.minFlowThresholdLps,
    pressureThresholdM: cfg.minPressureThresholdM,
    channelThresholds: {},
  }
}

/**
 * Causal leave-one-out common demand adjustment for multi-zone networks.
 * At step t only, estimates a common scaling factor alpha_{-z, t} using the
 * median of observed/expected flow ratios across all valid peer zones j != z,
 * preventing any target zone leak from absorbing into its own baseline.
 */
export function computeCausalAdjustedBaseline({
  zoneObservedFlow,
  zoneExpectedFlow,
  sigmaFlowBaseLps = DEFAULT_DETECTOR_CONFIG.fallbackFlowNoiseSdLps,
  config = DEFAULT_DETECTOR_CONFIG,
}) {
  const cfg = { ...DEFAULT_DETECTOR_CONFIG, ...config }
  const zones = [...zoneExpectedFlow.keys()]
  const result = new Map()

  for (const targetZone of zones) {
    const expFlow = zoneExpectedFlow.get(targetZone)
    const peerObsFlows = []
    const peerExpectedFlows = []
    const peerRatios = []
    const peerDeltas = []

    for (const peerZone of zones) {
      if (peerZone === targetZone) continue
      const pObs = zoneObservedFlow.get(peerZone)
      const pExp = zoneExpectedFlow.get(peerZone)
      if (isValidNumber(pObs) && isFiniteReal(pExp) && pExp > 0) {
        const ratio = pObs / pExp
        if (ratio >= 0.25 && ratio <= 4.0) {
          peerObsFlows.push(pObs)
          peerExpectedFlows.push(pExp)
          peerRatios.push(ratio)
          peerDeltas.push(pObs - pExp)
        }
      }
    }

    if (!isFiniteReal(expFlow) || expFlow <= 0) {
      result.set(targetZone, {
        zone: targetZone,
        adjusted: false,
        adjustmentMode: 'none',
        factor: 1,
        deltaLps: 0,
        expectedFlowLps: expFlow ?? null,
        adjustedExpectedFlowLps: expFlow ?? null,
        adjustmentSigmaLps: 0,
        peerZoneCount: peerRatios.length,
        uncertaintyNote: 'Missing or non-positive healthy expected flow.',
      })
      continue
    }

    if (peerRatios.length < cfg.minPeerZonesForAdjustment) {
      result.set(targetZone, {
        zone: targetZone,
        adjusted: false,
        adjustmentMode: 'none',
        factor: 1,
        deltaLps: 0,
        expectedFlowLps: Number(expFlow.toFixed(4)),
        adjustedExpectedFlowLps: Number(expFlow.toFixed(4)),
        adjustmentSigmaLps: 0,
        peerZoneCount: peerRatios.length,
        uncertaintyNote: `Only ${peerRatios.length}/${cfg.minPeerZonesForAdjustment} peer zones active; unadjusted baseline retained.`,
      })
      continue
    }

    const { median: multFactor } = medianAbsoluteDeviation(peerRatios)
    const { median: addDelta, mad: rawDeltaMad } = medianAbsoluteDeviation(peerDeltas)

    // Compare leave-one-out peer fit residuals for multiplicative demand scaling vs additive refill offset
    const multFitErrors = peerObsFlows.map((pObs, idx) => pObs - peerExpectedFlows[idx] * multFactor)
    const addFitErrors = peerObsFlows.map((pObs, idx) => pObs - (peerExpectedFlows[idx] + addDelta))
    const multFitMad = medianAbsoluteDeviation(multFitErrors).mad ?? 0
    const addFitMad = medianAbsoluteDeviation(addFitErrors).mad ?? 0

    // Unbiased cross-validation between additive demand/refill shift and multiplicative scaling across peers
    const useAdditiveOffset = addFitMad < multFitMad && expFlow + addDelta > 0

    const adjustedExpectedFlowLps = useAdditiveOffset
      ? expFlow + addDelta
      : expFlow * multFactor
    const effectiveFactor = adjustedExpectedFlowLps / expFlow
    const peerExpMedian = median(peerExpectedFlows) ?? 1.0

    // V2: propagate median estimation error using flow-space peer fit MAD scaled by 1/sqrt(M),
    // preventing small-zone ratio variance (sigma / small_expFlow) from inflating large-zone sigma.
    let adjustmentSigmaLps
    let peerRatioSpread
    if (useAdditiveOffset) {
      const peerFitSigma = cfg.madScaleFactor * addFitMad
      const effPeerSd = Math.max(sigmaFlowBaseLps, peerFitSigma)
      adjustmentSigmaLps = (1.2533 * effPeerSd) / Math.sqrt(peerDeltas.length)
      peerRatioSpread = peerExpMedian > 0 ? peerFitSigma / peerExpMedian : 0
    } else {
      const peerFitSigma = cfg.madScaleFactor * multFitMad
      const effPeerSd = Math.max(sigmaFlowBaseLps, peerFitSigma)
      const baseMedianSe = (1.2533 * effPeerSd) / Math.sqrt(peerRatios.length)
      adjustmentSigmaLps = peerExpMedian > 0 ? baseMedianSe * (expFlow / peerExpMedian) : baseMedianSe
      peerRatioSpread = peerExpMedian > 0 ? peerFitSigma / peerExpMedian : 0
    }

    result.set(targetZone, {
      zone: targetZone,
      adjusted: true,
      adjustmentMode: useAdditiveOffset ? 'additive_offset' : 'multiplicative_scale',
      factor: Number(effectiveFactor.toFixed(4)),
      deltaLps: Number((adjustedExpectedFlowLps - expFlow).toFixed(4)),
      expectedFlowLps: Number(expFlow.toFixed(4)),
      adjustedExpectedFlowLps: Number(adjustedExpectedFlowLps.toFixed(4)),
      adjustmentSigmaLps: Number(adjustmentSigmaLps.toFixed(4)),
      peerZoneCount: peerRatios.length,
      peerRatioSpread: Number(peerRatioSpread.toFixed(4)),
      uncertaintyNote: null,
    })
  }

  return result
}

/**
 * Integrate positive unexplained flow residuals discretely across valid,
 * non-terminal intervals:
 *   V_loss = sum(max(0, R_Q(t)) * intervalSeconds)
 * Excludes the terminal snapshot (step >= terminalStep), skips null/missing
 * observations without interpolation, and avoids rounding until output display.
 */
export function integrateWaterLoss({
  steps = [],
  residualByStep = new Map(),
  intervalSeconds = STEP_DURATION_SECONDS,
  terminalStep = null,
  comparisonWindow = [4, 9],
} = {}) {
  if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) {
    throw new Error('intervalSeconds must be positive')
  }
  const resMap =
    residualByStep instanceof Map
      ? residualByStep
      : new Map(Object.entries(residualByStep || {}).map(([k, v]) => [Number(k), v]))

  const sortedSteps = [...new Set(steps)]
    .filter(st => Number.isSafeInteger(st) && st >= 0 && (terminalStep === null || st < terminalStep))
    .sort((a, b) => a - b)

  let rawLossLitres = 0
  let scoringWindowRawLossLitres = 0
  let validFlowIntervals = 0
  let scoringValidIntervals = 0
  const flowGapSteps = []
  const missingStepGaps = []
  const validSteps = []

  for (let idx = 0; idx < sortedSteps.length; idx++) {
    const st = sortedSteps[idx]
    if (idx > 0 && st > sortedSteps[idx - 1] + 1) {
      for (let gap = sortedSteps[idx - 1] + 1; gap < st; gap++) {
        if (terminalStep === null || gap < terminalStep) missingStepGaps.push(gap)
      }
    }
    const r = resMap.get(st)
    if (typeof r !== 'number' || !Number.isFinite(r)) {
      flowGapSteps.push(st)
      continue
    }
    const contrib = Math.max(0, r) * intervalSeconds
    rawLossLitres += contrib
    validFlowIntervals++
    validSteps.push(st)
    if (st >= comparisonWindow[0] && st <= comparisonWindow[1]) {
      scoringWindowRawLossLitres += contrib
      scoringValidIntervals++
    }
  }

  const minStep = sortedSteps[0]
  const maxStep = sortedSteps.at(-1)
  const expectedSpanIntervals =
    sortedSteps.length > 0 && minStep !== undefined && maxStep !== undefined
      ? maxStep - minStep + 1
      : 0
  const missingFlowIntervals = flowGapSteps.length + missingStepGaps.length
  const observedDurationSec = validFlowIntervals * intervalSeconds
  const dataCoveragePct =
    expectedSpanIntervals > 0
      ? Number(((validFlowIntervals / expectedSpanIntervals) * 100).toFixed(1))
      : 0

  return {
    rawLossLitres: validFlowIntervals > 0 ? rawLossLitres : null,
    lossLitres: validFlowIntervals > 0 ? Number(rawLossLitres.toFixed(1)) : null,
    scoringWindowRawLossLitres: scoringValidIntervals > 0 ? scoringWindowRawLossLitres : null,
    scoringWindowLossLitres: scoringValidIntervals > 0 ? Number(scoringWindowRawLossLitres.toFixed(1)) : null,
    validFlowIntervals,
    missingFlowIntervals,
    flowGapSteps: [...new Set([...flowGapSteps, ...missingStepGaps])].sort((a, b) => a - b),
    validSteps,
    observedDurationSec,
    dataCoveragePct,
  }
}

/**
 * Compute dynamic incident priority scores using:
 *   100 * (wLoss * normalised water loss + wImpact * normalised network impact)
 * Validates weights sum to 1.0, never redistributes weights on missing impact,
 * distinguishes 0 impact from missing impact, and separates incomplete/ambiguous cases.
 */
export function computeIncidentPriorityQueue(incidents, config = DEFAULT_DETECTOR_CONFIG) {
  if (!Array.isArray(incidents) || !incidents.length) return []

  const wLoss = config?.priorityLossWeight ?? DEFAULT_DETECTOR_CONFIG.priorityLossWeight
  const wImpact = config?.priorityImpactWeight ?? DEFAULT_DETECTOR_CONFIG.priorityImpactWeight
  if (
    !Number.isFinite(wLoss) ||
    !Number.isFinite(wImpact) ||
    wLoss < 0 ||
    wImpact < 0 ||
    Math.abs(wLoss + wImpact - 1) > 1e-6
  ) {
    throw new Error(`Priority weights must be non-negative and sum to 1.0 (received ${wLoss} + ${wImpact})`)
  }

  const deduped = new Map()
  for (const item of incidents) {
    if (!item || !isValidZoneId(item.zone)) continue
    const key = `${item.run || 'unknown'}:${item.zone}`
    deduped.set(key, item)
  }

  const list = [...deduped.values()]
  if (!list.length) return []

  const cohortHasValidImpact = list.some(item => isValidNumber(item.affectedNodes))
  const maxLoss = Math.max(0, ...list.map(item => (isValidNumber(item.lossLitres) ? item.lossLitres : 0)))
  const validImpacts = list.map(item => item.affectedNodes).filter(isValidNumber)
  const maxImpact = validImpacts.length ? Math.max(0, ...validImpacts) : 0
  const zeroImpactCohort = validImpacts.length > 0 && maxImpact === 0

  const scored = list.map(item => {
    const hasLoss = isValidNumber(item.lossLitres)
    const loss = hasLoss ? item.lossLitres : 0
    const numericImpact = isValidNumber(item.affectedNodes) ? item.affectedNodes : null
    const hasImpactMetric = numericImpact !== null
    const normLoss = maxLoss > 0 ? loss / maxLoss : 0
    const normImpact = hasImpactMetric && maxImpact > 0 ? numericImpact / maxImpact : 0
    const priority = Number((100 * (wLoss * normLoss + wImpact * normImpact)).toFixed(1))

    const isAmbiguous =
      item.localisationState === 'Ambiguous location' || Boolean(item.locationAmbiguous)
    const missingFlowCoverage =
      typeof item.dataCoveragePct === 'number' && item.dataCoveragePct < 50
    const missingImpactInMixedCohort = !hasImpactMetric && cohortHasValidImpact
    const isDeferred = isAmbiguous || missingImpactInMixedCohort || missingFlowCoverage

    const dataCompleteness = !hasLoss
      ? 'missing_flow'
      : missingFlowCoverage
        ? 'incomplete_flow'
        : !hasImpactMetric
          ? 'partial_missing_impact'
          : item.impactStatus === 'incomplete_partial'
            ? 'partial_pressure_gaps'
            : 'complete'

    let priorityNote = ''
    if (isDeferred) {
      priorityNote = isAmbiguous
        ? 'Deferred/provisional: location remains ambiguous across zones.'
        : missingFlowCoverage
          ? `Deferred: low flow interval coverage (${item.dataCoveragePct}%).`
          : 'Deferred: hydraulic service impact missing while peer incidents have complete head tables.'
    } else if (zeroImpactCohort) {
      priorityNote =
        list.length === 1
          ? `0 affected junctions below service threshold; relative cohort score (${priority} pts) driven by unexplained volume.`
          : `0 junctions affected across cohort; ranked strictly by unexplained volume (${Math.round(wLoss * 100)}% volume weight).`
    } else if (!hasImpactMetric) {
      priorityNote = `Hydraulic impact unavailable (weights not redistributed; score capped at ${Math.round(wLoss * 100)} pts volume component).`
    } else if (list.length === 1) {
      priorityNote = 'Single-incident cohort max normalization (relative score only; not absolute severity).'
    } else {
      priorityNote = `Weighted score: ${Math.round(wLoss * 100)}% norm loss (${(normLoss * 100).toFixed(0)}%) + ${Math.round(wImpact * 100)}% norm impact (${(normImpact * 100).toFixed(0)}%).`
    }

    return {
      ...item,
      lossLitres: Number(loss.toFixed(1)),
      affectedNodes: numericImpact,
      priority,
      impactAvailable: hasImpactMetric && maxImpact > 0 ? true : Boolean(item.impactAvailable && hasImpactMetric),
      hasImpactData: hasImpactMetric,
      zeroImpactDrivenByVolume: zeroImpactCohort,
      isDeferred,
      queueCategory: isDeferred ? 'deferred' : 'comparable',
      dataCompleteness,
      normalizationBasis: 'cohort_maximum',
      cohortMaxLossLitres: Number(maxLoss.toFixed(1)),
      cohortMaxAffectedNodes: validImpacts.length ? maxImpact : null,
      singleIncidentCohort: list.length === 1,
      weights: { loss: wLoss, impact: wImpact },
      priorityNote,
    }
  })

  scored.sort(
    (a, b) =>
      Number(a.isDeferred) - Number(b.isDeferred) ||
      b.priority - a.priority ||
      b.lossLitres - a.lossLitres ||
      String(a.zone).localeCompare(String(b.zone)) ||
      String(a.run || '').localeCompare(String(b.run || ''))
  )

  return scored.map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }))
}

/**
 * Create initial one-sided upper flow CUSUM state for one monitoring zone.
 */
export function createZoneCusumState(zone, calibrationSource = 'unknown') {
  return {
    zone,
    cusum: 0,
    peakCusum: 0,
    standardizedResidual: null,
    thresholdCrossing: false,
    sustainedCrossing: false,
    firstAlarmStep: null,
    consecutiveValidSteps: 0,
    positiveDriftStreak: 0,
    alarmStreak: 0,
    validSampleCount: 0,
    missingFlowStreak: 0,
    gapResetCount: 0,
    lastStep: null,
    gapResetApplied: false,
    calibrationSource,
  }
}

/**
 * Advance a zone's one-sided upper flow CUSUM by one causal step:
 *   Z_t = (rQ_t - mu0) / sigma0
 *   C_t = max(0, C_{t-1} + Z_t - k)
 * Explicitly decays/resets across missed time intervals or missing flow readings
 * without absorbing outages or emitting NaN on zero variance.
 */
export function advanceZoneCusum(
  prevState,
  {
    step,
    residualLps,
    mu0 = 0,
    sigma0 = DEFAULT_DETECTOR_CONFIG.fallbackFlowNoiseSdLps,
    calibrationSource = null,
    config = DEFAULT_DETECTOR_CONFIG,
  }
) {
  const cfg = { ...DEFAULT_DETECTOR_CONFIG, ...config }
  const next = {
    ...(prevState ?? createZoneCusumState('unknown', calibrationSource || 'unknown')),
    ...(calibrationSource ? { calibrationSource } : {}),
    gapResetApplied: false,
  }

  if (next.lastStep !== null && Number.isSafeInteger(step)) {
    const gap = step - next.lastStep - 1
    if (gap >= cfg.cusumMaxGapSteps) {
      next.cusum = 0
      next.consecutiveValidSteps = 0
      next.positiveDriftStreak = 0
      next.alarmStreak = 0
      next.thresholdCrossing = false
      next.sustainedCrossing = false
      next.gapResetCount += 1
      next.gapResetApplied = true
    } else if (gap > 0) {
      next.cusum = Number((next.cusum * 0.5 ** gap).toFixed(4))
      next.consecutiveValidSteps = 0
      next.positiveDriftStreak = 0
      next.alarmStreak = 0
    }
  }

  next.lastStep = step

  if (residualLps === null || !isFiniteReal(residualLps)) {
    next.missingFlowStreak += 1
    next.consecutiveValidSteps = 0
    next.positiveDriftStreak = 0
    next.alarmStreak = 0
    next.standardizedResidual = null
    next.sustainedCrossing = false
    if (next.missingFlowStreak >= cfg.cusumMaxGapSteps && next.cusum > 0) {
      next.cusum = 0
      next.thresholdCrossing = false
      next.gapResetCount += 1
      next.gapResetApplied = true
    } else {
      next.thresholdCrossing = next.cusum > cfg.cusumH
    }
    return next
  }

  next.missingFlowStreak = 0
  next.validSampleCount += 1
  next.consecutiveValidSteps += 1

  const z = standardizedResidual(residualLps, mu0, sigma0, 1e-6)
  if (z === null) {
    next.standardizedResidual = null
    next.thresholdCrossing = false
    next.sustainedCrossing = false
    return next
  }

  next.standardizedResidual = Number(z.toFixed(4))
  next.cusum = Number(Math.max(0, next.cusum + z - cfg.cusumK).toFixed(4))
  next.peakCusum = Number(Math.max(next.peakCusum, next.cusum).toFixed(4))
  next.thresholdCrossing = next.cusum > cfg.cusumH

  if (z > cfg.cusumK) next.positiveDriftStreak += 1
  else next.positiveDriftStreak = 0

  if (next.thresholdCrossing) {
    if (next.firstAlarmStep === null) next.firstAlarmStep = step
    next.alarmStreak += 1
  } else {
    next.alarmStreak = 0
  }

  next.sustainedCrossing =
    next.thresholdCrossing &&
    next.consecutiveValidSteps >= cfg.cusumMinConsecutiveSteps &&
    next.positiveDriftStreak >= cfg.cusumMinConsecutiveSteps &&
    next.alarmStreak >= 1

  return next
}

/**
 * Create initial Phase 3 causal temporal classification state for one zone.
 */
export function createZoneTemporalState(zone) {
  return {
    zone,
    internalState: 'Normal',
    validObservationCount: 0,
    consecutiveAbnormalCount: 0,
    sigDriftStreak: 0,
    strongDriftStreak: 0,
    surgeDriftStreak: 0,
    peakStreakZ: 0,
    positiveResidualCount: 0,
    rollingWindow: [],
    rollingMeanResidualLps: null,
    rollingResidualSdLps: null,
    positiveResidualPersistence: 0,
    sustainedExcessDurationSec: 0,
    recoveryStreak: 0,
    recoveryStep: null,
    firstAbnormalStep: null,
    lastAbnormalStep: null,
    hasUnconfirmedAnomaly: false,
    confirmedLeakActive: false,
  }
}

/**
 * Update per-zone causal temporal features & classification state machine using
 * only observations through the current step. Explicitly distinguishes short
 * recovering demand pulses from sustained leaks and preserves completed incidents.
 */
export function advanceZoneTemporalState(
  prevTemporal,
  prevCusum,
  {
    step,
    stepSeconds = STEP_DURATION_SECONDS,
    residualLps,
    flowExceeded,
    pressureExceeded,
    zoneAllPressurePresent,
    missingFlow,
    config = DEFAULT_DETECTOR_CONFIG,
  }
) {
  const cfg = { ...DEFAULT_DETECTOR_CONFIG, ...config }
  const tState = {
    ...(prevTemporal ?? createZoneTemporalState(prevCusum.zone)),
    rollingWindow: [...(prevTemporal?.rollingWindow ?? [])],
  }
  const cusum = { ...prevCusum }
  const z = cusum.standardizedResidual

  if (missingFlow || residualLps === null || !isFiniteReal(residualLps)) {
    tState.consecutiveAbnormalCount = 0
    tState.sigDriftStreak = 0
    tState.strongDriftStreak = 0
    tState.surgeDriftStreak = 0
    tState.peakStreakZ = 0
    tState.sustainedExcessDurationSec = 0
    tState.recoveryStreak = 0
    tState.internalState = tState.confirmedLeakActive
      ? 'Persistent abnormality'
      : tState.hasUnconfirmedAnomaly
        ? 'Candidate anomaly'
        : 'Insufficient evidence'
    return { temporal: tState, cusum }
  }

  tState.validObservationCount += 1
  tState.rollingWindow.push(residualLps)
  if (tState.rollingWindow.length > cfg.rollingWindowSteps) {
    tState.rollingWindow.shift()
  }
  tState.rollingMeanResidualLps = Number(mean(tState.rollingWindow).toFixed(4))
  tState.rollingResidualSdLps =
    tState.rollingWindow.length >= 2
      ? Number((sampleStdDev(tState.rollingWindow) ?? 0).toFixed(4))
      : 0
  const posInWindow = tState.rollingWindow.filter(v => v > 0).length
  tState.positiveResidualPersistence = Number((posInWindow / tState.rollingWindow.length).toFixed(3))

  const stepAbnormal =
    flowExceeded ||
    pressureExceeded ||
    (z !== null && z > cfg.cusumK) ||
    (cusum.thresholdCrossing && z !== null && z > 0)

  // V2: one-sided baseline recovery (at or below recoveryZThreshold)
  const stepRecoveredBaseline = z !== null && z <= cfg.recoveryZThreshold

  if (z !== null && z > cfg.cusumK) {
    tState.consecutiveAbnormalCount += 1
    if (z >= cfg.significantDriftZThreshold) tState.sigDriftStreak += 1
    else tState.sigDriftStreak = 0
    // Keep cumulative count of >= 1.25 sigma readings across the active streak so gradual ramps aren't wiped by a 1.1 sigma step
    if (z >= cfg.strongDriftZThreshold) tState.strongDriftStreak += 1
    if (z >= cfg.highAmplitudeSurgeZThreshold) tState.surgeDriftStreak += 1
    else tState.surgeDriftStreak = 0
    tState.peakStreakZ = Math.max(tState.peakStreakZ, z)
    tState.positiveResidualCount += 1
    tState.recoveryStreak = 0
    if (tState.firstAbnormalStep === null) tState.firstAbnormalStep = step
    tState.lastAbnormalStep = step
  } else if (pressureExceeded) {
    tState.consecutiveAbnormalCount += 1
    tState.sigDriftStreak = 0
    tState.strongDriftStreak = 0
    tState.surgeDriftStreak = 0
    tState.recoveryStreak = 0
    if (tState.firstAbnormalStep === null) tState.firstAbnormalStep = step
    tState.lastAbnormalStep = step
  } else {
    tState.consecutiveAbnormalCount = 0
    tState.sigDriftStreak = 0
    tState.strongDriftStreak = 0
    tState.surgeDriftStreak = 0
    tState.peakStreakZ = 0
    if (stepRecoveredBaseline) {
      tState.recoveryStreak += 1
    } else {
      tState.recoveryStreak = 0
    }
  }
  tState.sustainedExcessDurationSec = tState.consecutiveAbnormalCount * stepSeconds

  const collapsedAfterSpike =
    tState.peakStreakZ >= cfg.spikeCollapsePeakZ &&
    z !== null &&
    z < cfg.spikeCollapseFraction * tState.peakStreakZ

  const requiredConsecutiveSteps =
    tState.surgeDriftStreak >= cfg.cusumMinConsecutiveSteps
      ? cfg.highAmplitudeSurgeRequiredSteps
      : cfg.cusumMinConsecutiveSteps

  const hasSustainedCusum =
    cusum.thresholdCrossing &&
    tState.validObservationCount >= cfg.minValidObservations &&
    tState.consecutiveAbnormalCount >= requiredConsecutiveSteps &&
    tState.sigDriftStreak >= requiredConsecutiveSteps &&
    tState.strongDriftStreak >= cfg.minStrongStepsInStreak &&
    !collapsedAfterSpike &&
    cusum.alarmStreak >= cfg.minSustainedAlarmSteps

  const hasSustainedPressureFlow =
    (flowExceeded || pressureExceeded) &&
    pressureExceeded &&
    tState.consecutiveAbnormalCount >= cfg.persistenceRequired

  const candidateTrigger =
    flowExceeded ||
    pressureExceeded ||
    (z !== null && z >= cfg.candidateAnomalyZThreshold) ||
    cusum.cusum >= cfg.candidateCusumThreshold

  if (stepAbnormal && !stepRecoveredBaseline) {
    if (
      hasSustainedCusum ||
      hasSustainedPressureFlow ||
      (flowExceeded &&
        !zoneAllPressurePresent &&
        !collapsedAfterSpike &&
        tState.consecutiveAbnormalCount >= cfg.cusumMinConsecutiveSteps &&
        tState.strongDriftStreak >= cfg.minStrongStepsInStreak)
    ) {
      tState.internalState = 'Persistent abnormality'
      tState.confirmedLeakActive = true
      tState.hasUnconfirmedAnomaly = false
    } else if (tState.confirmedLeakActive) {
      tState.internalState = 'Persistent abnormality'
    } else if (candidateTrigger || tState.hasUnconfirmedAnomaly) {
      tState.internalState = 'Candidate anomaly'
      tState.hasUnconfirmedAnomaly = true
    } else {
      // Minor sub-candidate residual fluctuation while CUSUM builds stays Normal instead of spamming Review needed
      tState.internalState = 'Normal'
    }
    return { temporal: tState, cusum }
  }

  // Handle recovery towards healthy baseline
  if (tState.confirmedLeakActive) {
    if (tState.recoveryStreak >= cfg.recoveryStepsRequired) {
      tState.internalState = 'Completed incident'
      tState.confirmedLeakActive = false
      tState.recoveryStep = step
      tState.firstAbnormalStep = null
      // Reset live CUSUM once completed episode has recovered cleanly
      cusum.cusum = 0
      cusum.thresholdCrossing = false
      cusum.sustainedCrossing = false
      cusum.alarmStreak = 0
      cusum.positiveDriftStreak = 0
    } else {
      tState.internalState = 'Recovery'
      cusum.cusum = Number((cusum.cusum * cfg.postRecoveryCusumDecay).toFixed(4))
      cusum.thresholdCrossing = cusum.cusum > cfg.cusumH
      cusum.sustainedCrossing = false
    }
    return { temporal: tState, cusum }
  }

  if (tState.hasUnconfirmedAnomaly || cusum.cusum > 0) {
    if (stepRecoveredBaseline) {
      cusum.cusum = Number((cusum.cusum * cfg.postRecoveryCusumDecay).toFixed(4))
      cusum.thresholdCrossing = cusum.cusum > cfg.cusumH
      cusum.sustainedCrossing = false
    }
    const clearedSubCandidate =
      !tState.hasUnconfirmedAnomaly &&
      cusum.cusum < cfg.candidateCusumThreshold * 0.5 &&
      (z === null || z < cfg.candidateAnomalyZThreshold)

    if (
      tState.recoveryStreak >= cfg.recoveryStepsRequired ||
      clearedSubCandidate ||
      (tState.hasUnconfirmedAnomaly &&
        cusum.cusum < cfg.candidateCusumThreshold * 0.35 &&
        (z === null || z < cfg.candidateAnomalyZThreshold) &&
        tState.consecutiveAbnormalCount < 2 &&
        !(tState.recoveryStreak === 1 && cusum.cusum >= 0.5))
    ) {
      tState.internalState = 'Normal'
      tState.hasUnconfirmedAnomaly = false
      tState.firstAbnormalStep = null
      tState.recoveryStep = step
      if (tState.recoveryStreak >= cfg.recoveryStepsRequired) {
        cusum.cusum = 0
        cusum.thresholdCrossing = false
        cusum.sustainedCrossing = false
        cusum.alarmStreak = 0
        cusum.positiveDriftStreak = 0
      }
    } else if (stepRecoveredBaseline && tState.hasUnconfirmedAnomaly) {
      tState.internalState = 'Temporary consumption pulse'
    } else if (tState.hasUnconfirmedAnomaly || cusum.cusum >= cfg.candidateCusumThreshold) {
      tState.internalState = 'Candidate anomaly'
      tState.hasUnconfirmedAnomaly = true
    } else {
      tState.internalState = 'Normal'
    }
    return { temporal: tState, cusum }
  }

  // No unconfirmed anomaly, no active leak, and CUSUM is already at zero -> cleanly Normal
  tState.internalState = 'Normal'
  return { temporal: tState, cusum }
}
/**
 * Run end-to-end causal analytics on a telemetry run against a healthy baseline,
 * adaptive thresholds, per-zone CUSUM, temporal state classification, and
 * preserved leak incident history.
 */
export function analyzeTelemetryRun({
  history = [],
  reference = [],
  network = null,
  digitalTwin = null,
  refData = referenceData,
  config = DEFAULT_DETECTOR_CONFIG,
  periodicBaseline = false,
  healthyResiduals = null,
} = {}) {
  const cfg = { ...DEFAULT_DETECTOR_CONFIG, ...config }
  const stepSeconds = digitalTwin?.manifest?.sample_seconds ?? STEP_DURATION_SECONDS
  const serviceThresholdM = digitalTwin?.manifest?.service_threshold_m ?? 12.0
  const sensorCatalog = buildSensorCatalog(digitalTwin, network)
  const { run, samples, duplicateCount, invalidCount } = prepareRunSamples(history)
  const isCitywide =
    samples.some(s => Boolean(s.sensors)) ||
    Boolean(digitalTwin?.manifest?.stats?.zones > 1)
  const effectiveReference =
    isCitywide &&
    cfg.useNormalBaselineForCitywide &&
    Array.isArray(digitalTwin?.normalBaseline) &&
    digitalTwin.normalBaseline.length > 0 &&
    (!Array.isArray(reference) || !reference.length || reference === digitalTwin.healthyBaseline)
      ? digitalTwin.normalBaseline
      : reference
  const calibration = calibrateThresholds(effectiveReference, cfg, healthyResiduals, {
    isCitywide,
    digitalTwin,
  })

  const refByStep = new Map()
  if (Array.isArray(effectiveReference)) {
    for (const row of effectiveReference) {
      if (row && Number.isSafeInteger(row.step) && row.step >= 0 && !refByStep.has(row.step)) {
        refByStep.set(row.step, row)
      }
    }
  }

  if (!samples.length || !refByStep.size) {
    return {
      run,
      status: 'Insufficient data',
      zone: null,
      alternative: null,
      confidence: null,
      lossLitres: null,
      financialImpactInr: null,
      costPerKlInr: refData.bwssb.avgCostPerKlInr,
      affectedNodes: null,
      priority: null,
      reason: !samples.length
        ? 'No valid sensor telemetry samples in active run.'
        : 'Healthy baseline reference is required to compute residuals.',
      calibration,
      baselineAdjustment: null,
      cusum: null,
      temporalClassification: null,
      statisticalEvidence: null,
      preservedIncidents: [],
      recoveryStatus: 'none',
      latestResiduals: null,
      persistence: { anomalousInWindow: 0, windowSize: 0, required: cfg.persistenceRequired },
      missingChannels: [],
      missingIntervalCount: 0,
      duplicateCount,
      invalidCount,
      localisationStatus: 'unavailable',
      localisationState: 'Insufficient evidence',
      localisationReason: !samples.length
        ? 'No valid sensor telemetry samples in active run.'
        : 'Healthy baseline reference is required to compute residuals.',
      historicalComparison: null,
      incidents: [],
      stepDiagnostics: [],
    }
  }

  const orderedRef = [...refByStep.values()].sort((a, b) => a.step - b.step)
  const manifestSteps = digitalTwin?.manifest?.steps
  const terminalStep =
    Array.isArray(manifestSteps) && manifestSteps.length >= 2
      ? Math.max(...manifestSteps)
      : orderedRef.length === 13 && orderedRef[0]?.step === 0 && orderedRef.at(-1)?.step === 12
        ? 12
        : null
  const comparisonWindow = [cfg.comparisonWindowStartStep ?? 4, cfg.comparisonWindowEndStep ?? 9]
  const stepDiagnostics = []
  let missingIntervalCount = 0
  const zoneCusumStates = new Map()
  const zoneTemporalStates = new Map()
  const preservedIncidentsMap = new Map()
  const rawFlowNoise = digitalTwin?.modelAssumptions?.flow_noise_sd_lps
  const rawPressNoise = digitalTwin?.modelAssumptions?.pressure_noise_sd_m
  const modelFlowNoiseSd =
    typeof rawFlowNoise === 'number' && Number.isFinite(rawFlowNoise) && rawFlowNoise > 0
      ? rawFlowNoise
      : cfg.fallbackFlowNoiseSdLps
  const modelPressNoiseSd =
    typeof rawPressNoise === 'number' && Number.isFinite(rawPressNoise) && rawPressNoise > 0
      ? rawPressNoise
      : cfg.fallbackPressureNoiseSdM

  const baseFlowSigma = Math.max(
    calibration.robustSigmaFlowLps ??
      (isCitywide ? modelFlowNoiseSd : calibration.flowThresholdLps / cfg.flowSigmaMultiplier),
    1e-6
  )
  const basePressSigma = Math.max(
    calibration.robustSigmaPressureM ??
      (isCitywide ? modelPressNoiseSd : calibration.pressureThresholdM / cfg.pressureSigmaMultiplier),
    1e-6
  )
  const mu0Flow = calibration.medianFlowResidualLps ?? 0

  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i]
    if (i > 0 && sample.step > samples[i - 1].step + 1) {
      missingIntervalCount += sample.step - samples[i - 1].step - 1
    }

    let baseline = refByStep.get(sample.step) ?? null
    if (!baseline && periodicBaseline && orderedRef.length) {
      baseline = orderedRef[sample.step % orderedRef.length]
    }

    if (sample.sensors) {
      const obsSensors = sample.sensors
      const expSensors = baseline?.sensors ?? null
      const sensorIds = sensorCatalog.size
        ? [...new Set([...sensorCatalog.keys(), ...Object.keys(obsSensors)])]
        : Object.keys(obsSensors)

      const zoneObsFlow = new Map()
      const zoneExpFlow = new Map()
      const zoneFlowIds = new Map()
      const zonePressureSensors = new Map()
      const missingChannels = []

      for (const id of sensorIds) {
        const meta = parseSensorMeta(id, sensorCatalog)
        const obs = obsSensors[id] ?? null
        const exp = expSensors?.[id] ?? null
        if (obs === null) missingChannels.push(id)
        const z = meta.zone || 'CITY'

        if (meta.kind === 'flow') {
          if (!zoneFlowIds.has(z)) zoneFlowIds.set(z, [])
          zoneFlowIds.get(z).push(id)
          if (baseline && isValidNumber(obs) && isValidNumber(exp)) {
            zoneObsFlow.set(z, (zoneObsFlow.get(z) ?? 0) + obs)
            zoneExpFlow.set(z, (zoneExpFlow.get(z) ?? 0) + exp)
          } else {
            if (zoneExpFlow.has(z) === false && baseline && isValidNumber(exp)) {
              zoneExpFlow.set(z, exp)
            }
            if (obs === null) zoneObsFlow.set(z, null)
          }
        } else {
          if (!zonePressureSensors.has(z)) zonePressureSensors.set(z, [])
          zonePressureSensors.get(z).push({ id, obs, exp })
        }
      }

      const demandAdjByZone = baseline
        ? computeCausalAdjustedBaseline({
            zoneObservedFlow: zoneObsFlow,
            zoneExpectedFlow: zoneExpFlow,
            sigmaFlowBaseLps: baseFlowSigma,
            config: cfg,
          })
        : new Map()

      const sensorResiduals = {}
      const rawSensorResiduals = {}
      const sensorSigmas = {}
      const zoneStats = {}
      const allZones = new Set([
        ...zoneFlowIds.keys(),
        ...zonePressureSensors.keys(),
        ...zoneObsFlow.keys(),
        ...zoneExpFlow.keys(),
      ])

      let obsFlowSum = 0
      let expFlowSum = 0
      let adjExpFlowSum = 0
      let adjFlowResSum = 0
      let validFlowZoneCount = 0

      for (const z of allZones) {
        const obsQ = zoneObsFlow.get(z) ?? null
        const expQ = zoneExpFlow.get(z) ?? null
        const adjInfo = demandAdjByZone.get(z)
        const adjExpQ = adjInfo?.adjustedExpectedFlowLps ?? expQ
        const adjSigma = adjInfo?.adjustmentSigmaLps ?? 0
        const effSigmaQ = Math.sqrt(baseFlowSigma ** 2 + adjSigma ** 2)
        const flowChannelId = zoneFlowIds.get(z)?.[0] || `BLR-${z}-Q0`
        const channelCal = calibration.channelThresholds?.[flowChannelId]
        const zoneFlowMu = channelCal?.median ?? mu0Flow
        const zoneFlowSigma = channelCal?.sigma ? Math.sqrt(channelCal.sigma ** 2 + adjSigma ** 2) : effSigmaQ
        const adaptiveFlowThreshold = Number(
          (zoneFlowMu + cfg.flowSigmaMultiplier * zoneFlowSigma).toFixed(4)
        )

        let rawRQ = null
        let adjRQ = null
        if (baseline && isValidNumber(obsQ) && isValidNumber(expQ)) {
          rawRQ = Number((obsQ - expQ).toFixed(4))
          adjRQ = Number((obsQ - adjExpQ).toFixed(4))
          obsFlowSum += obsQ
          expFlowSum += expQ
          adjExpFlowSum += adjExpQ
          adjFlowResSum += adjRQ
          validFlowZoneCount++
          rawSensorResiduals[flowChannelId] = rawRQ
          sensorResiduals[flowChannelId] = adjRQ
          sensorSigmas[flowChannelId] = zoneFlowSigma
        } else {
          rawSensorResiduals[flowChannelId] = null
          sensorResiduals[flowChannelId] = null
          sensorSigmas[flowChannelId] = zoneFlowSigma
        }

        // Advance per-zone one-sided upper CUSUM
        const prevCusum = zoneCusumStates.get(z) ?? createZoneCusumState(z, calibration.source)
        const rawNextCusum = advanceZoneCusum(prevCusum, {
          step: sample.step,
          residualLps: adjRQ,
          mu0: zoneFlowMu,
          sigma0: zoneFlowSigma,
          calibrationSource: calibration.source,
          config: cfg,
        })

        // Per-zone pressure deficits and channel availability
        const pList = zonePressureSensors.get(z) ?? []
        let zoneMaxDeficit = null
        let zoneWorstChannel = flowChannelId
        let zoneValidP = 0
        const zoneMissingP = []
        for (const p of pList) {
          const pSig = calibration.channelThresholds?.[p.id]?.sigma ?? basePressSigma
          sensorSigmas[p.id] = pSig
          if (baseline && isValidNumber(p.obs) && isValidNumber(p.exp)) {
            const def = Number((p.exp - p.obs).toFixed(4))
            sensorResiduals[p.id] = def
            rawSensorResiduals[p.id] = def
            zoneValidP++
            if (zoneMaxDeficit === null || def > zoneMaxDeficit) {
              zoneMaxDeficit = def
              zoneWorstChannel = p.id
            }
          } else {
            sensorResiduals[p.id] = null
            rawSensorResiduals[p.id] = null
            if (p.obs === null) zoneMissingP.push(p.id)
          }
        }

        const zonePressurePresentAll = pList.length > 0 && zoneValidP === pList.length
        const zoneFlowExceeded = adjRQ !== null && adjRQ >= adaptiveFlowThreshold
        const zonePressureExceeded =
          zoneMaxDeficit !== null && zoneMaxDeficit >= calibration.pressureThresholdM

        // Advance Phase 3 causal temporal classifier for this zone
        const prevTemporal = zoneTemporalStates.get(z) ?? createZoneTemporalState(z)
        const { temporal: nextTemporal, cusum: nextCusum } = advanceZoneTemporalState(
          prevTemporal,
          rawNextCusum,
          {
            step: sample.step,
            stepSeconds,
            residualLps: adjRQ,
            flowExceeded: zoneFlowExceeded,
            pressureExceeded: zonePressureExceeded,
            zoneAllPressurePresent: zonePressurePresentAll,
            missingFlow: adjRQ === null,
            config: cfg,
          }
        )
        zoneCusumStates.set(z, nextCusum)
        zoneTemporalStates.set(z, nextTemporal)

        const zoneCusumAlarm = nextCusum.thresholdCrossing
        const zoneSustainedCusum = nextCusum.sustainedCrossing

        zoneStats[z] = {
          zone: z,
          internalState: nextTemporal.internalState,
          validObservationCount: nextTemporal.validObservationCount,
          consecutiveAbnormalCount: nextTemporal.consecutiveAbnormalCount,
          sustainedExcessDurationSec: nextTemporal.sustainedExcessDurationSec,
          rollingMeanResidualLps: nextTemporal.rollingMeanResidualLps,
          rollingResidualSdLps: nextTemporal.rollingResidualSdLps,
          positiveResidualPersistence: nextTemporal.positiveResidualPersistence,
          recoveryStreak: nextTemporal.recoveryStreak,
          recoveryStep: nextTemporal.recoveryStep,
          firstAbnormalStep: nextTemporal.firstAbnormalStep,
          lastAbnormalStep: nextTemporal.lastAbnormalStep,
          observedFlowLps: isValidNumber(obsQ) ? Number(obsQ.toFixed(4)) : null,
          expectedFlowLps: isValidNumber(expQ) ? Number(expQ.toFixed(4)) : null,
          adjustedExpectedFlowLps: isValidNumber(adjExpQ) ? Number(adjExpQ.toFixed(4)) : null,
          demandAdjusted: Boolean(adjInfo?.adjusted),
          adjustmentFactor: adjInfo?.factor ?? 1,
          adjustmentUncertaintyLps: Number(adjSigma.toFixed(4)),
          rawFlowResidualLps: rawRQ,
          flowResidualLps: adjRQ,
          sigmaFlowLps: Number(zoneFlowSigma.toFixed(4)),
          flowThresholdLps: adaptiveFlowThreshold,
          standardizedFlowResidual: nextCusum.standardizedResidual,
          cusum: nextCusum.cusum,
          peakCusum: nextCusum.peakCusum,
          cusumAlarm: zoneCusumAlarm,
          sustainedCusum: zoneSustainedCusum,
          firstAlarmStep: nextCusum.firstAlarmStep,
          consecutiveValidSteps: nextCusum.consecutiveValidSteps,
          positiveDriftStreak: nextCusum.positiveDriftStreak,
          maxDeficitM: zoneMaxDeficit,
          worstPressureChannel: zoneWorstChannel,
          pressureCount: zoneValidP,
          totalPressureCount: pList.length,
          allZonePressurePresent: zonePressurePresentAll,
          missingChannels: [...(obsQ === null ? [flowChannelId] : []), ...zoneMissingP],
          flowExceeded: zoneFlowExceeded,
          pressureExceeded: zonePressureExceeded,
          isAnomalous:
            nextTemporal.internalState === 'Candidate anomaly' ||
            nextTemporal.internalState === 'Persistent abnormality' ||
            zoneFlowExceeded ||
            zonePressureExceeded ||
            zoneCusumAlarm,
          isLocalizedCandidate: nextTemporal.internalState === 'Persistent abnormality',
        }
      }

      const zoneList = Object.values(zoneStats)
      // Check spatial distribution across functioning zones for common vs localized excess
      const simultaneouslyExcessZones = zoneList.filter(
        zs => zs.flowExceeded || (zs.standardizedFlowResidual !== null && zs.standardizedFlowResidual >= 2.0) || zs.pressureExceeded
      )
      const sortedCusums = [...zoneList].sort((a, b) => b.cusum - a.cusum)
      const topCusum = sortedCusums[0]?.cusum ?? 0
      const secondCusum = sortedCusums[1]?.cusum ?? 0
      const dominantRatio = topCusum / Math.max(secondCusum, 0.5)
      const multiZoneAmbiguous =
        simultaneouslyExcessZones.length >= cfg.simultaneousMultiZoneReviewCount &&
        dominantRatio < 1.5

      if (multiZoneAmbiguous) {
        for (const zs of zoneList) {
          if (zs.isLocalizedCandidate) {
            zs.isLocalizedCandidate = false
            zs.internalState = 'Candidate anomaly'
            const tObj = zoneTemporalStates.get(zs.zone)
            if (tObj) {
              tObj.confirmedLeakActive = false
              tObj.internalState = 'Candidate anomaly'
            }
          }
        }
      }

      // Causal incident preservation: record confirmed leaks and retain recovered episodes
      for (const zs of zoneList) {
        const incKey = `${run}:${zs.zone}`
        const existingInc = preservedIncidentsMap.get(incKey)
        if (zs.internalState === 'Persistent abnormality') {
          const onset = zs.firstAbnormalStep ?? zs.firstAlarmStep ?? sample.step
          const isNewEpisode = !existingInc || existingInc.status === 'recovered'
          const resMap = new Map()
          const candidateSteps = []

          if (isNewEpisode) {
            for (const d of stepDiagnostics) {
              if (d.step >= onset && (terminalStep === null || d.step < terminalStep)) {
                const rVal = d.zoneStats?.[zs.zone]?.flowResidualLps ?? null
                if (rVal !== null && rVal > 0) {
                  candidateSteps.push(d.step)
                  resMap.set(d.step, rVal)
                }
              }
            }
          } else {
            for (const st of existingInc.suspectedSteps) {
              if (terminalStep === null || st < terminalStep) {
                candidateSteps.push(st)
                const prevDiag = stepDiagnostics.find(d => d.step === st)
                resMap.set(st, prevDiag?.zoneStats?.[zs.zone]?.flowResidualLps ?? null)
              }
            }
          }

          if (terminalStep === null || sample.step < terminalStep) {
            candidateSteps.push(sample.step)
            resMap.set(sample.step, zs.flowResidualLps ?? null)
          }

          const volStats = integrateWaterLoss({
            steps: candidateSteps,
            residualByStep: resMap,
            intervalSeconds: stepSeconds,
            terminalStep,
            comparisonWindow,
          })

          if (isNewEpisode) {
            preservedIncidentsMap.set(incKey, {
              run,
              zone: zs.zone,
              firstAbnormalStep: onset,
              firstDetectionStep: sample.step,
              estimatedOnsetStep: onset,
              lastAbnormalStep: sample.step,
              recoveryStep: null,
              status: 'active',
              internalState: 'Persistent abnormality',
              peakCusum: zs.cusum,
              peakFlowResidualLps: zs.flowResidualLps ?? 0,
              peakStandardizedResidual: zs.standardizedFlowResidual ?? 0,
              suspectedSteps: new Set(volStats.validSteps),
              rawLossLitres: volStats.rawLossLitres ?? 0,
              lossLitres: volStats.lossLitres ?? 0,
              scoringWindowLossLitres: volStats.scoringWindowLossLitres,
              validFlowIntervals: volStats.validFlowIntervals,
              missingFlowIntervals: volStats.missingFlowIntervals,
              flowGapSteps: volStats.flowGapSteps,
              observedDurationSec: volStats.observedDurationSec,
              dataCoveragePct: volStats.dataCoveragePct,
              reason: `Sustained excess flow (+${(zs.flowResidualLps ?? 0).toFixed(2)} L/s, CUSUM ${zs.cusum.toFixed(2)}>${cfg.cusumH}) over ${zs.consecutiveAbnormalCount} consecutive steps.`,
            })
          } else {
            existingInc.suspectedSteps = new Set(volStats.validSteps)
            existingInc.rawLossLitres = volStats.rawLossLitres ?? existingInc.rawLossLitres ?? 0
            existingInc.lossLitres = volStats.lossLitres ?? existingInc.lossLitres ?? 0
            existingInc.scoringWindowLossLitres = volStats.scoringWindowLossLitres
            existingInc.validFlowIntervals = volStats.validFlowIntervals
            existingInc.missingFlowIntervals = volStats.missingFlowIntervals
            existingInc.flowGapSteps = volStats.flowGapSteps
            existingInc.observedDurationSec = volStats.observedDurationSec
            existingInc.dataCoveragePct = volStats.dataCoveragePct
            existingInc.lastAbnormalStep = sample.step
            existingInc.peakCusum = Math.max(existingInc.peakCusum, zs.cusum)
            existingInc.peakFlowResidualLps = Math.max(existingInc.peakFlowResidualLps, zs.flowResidualLps ?? 0)
            existingInc.peakStandardizedResidual = Math.max(
              existingInc.peakStandardizedResidual,
              zs.standardizedFlowResidual ?? 0
            )
            existingInc.reason = `Sustained excess flow (peak +${existingInc.peakFlowResidualLps.toFixed(2)} L/s, CUSUM ${existingInc.peakCusum.toFixed(2)}>${cfg.cusumH}).`
          }
          if (digitalTwin?.signaturesByStep) {
            const epInc = preservedIncidentsMap.get(incKey)
            const epOnset = epInc?.firstAbnormalStep ?? onset
            const epObsSteps = []
            for (const d of stepDiagnostics) {
              if (d.step >= epOnset && d.step < sample.step && d.sensorResiduals) {
                epObsSteps.push({
                  step: d.step,
                  observedResiduals: d.sensorResiduals,
                  channelSigmas: d.sensorSigmas ?? null,
                })
              }
            }
            epObsSteps.push({
              step: sample.step,
              observedResiduals: sensorResiduals,
              channelSigmas: sensorSigmas,
            })
            const epSigMatch = matchPressureSignature({
              step: sample.step,
              stepObservations: epObsSteps,
              sensorCatalog,
              signaturesByStep: digitalTwin.signaturesByStep,
              flowNoiseSdLps: modelFlowNoiseSd,
              pressureNoiseSdM: modelPressNoiseSd,
              zoneAmbiguityRelativeMargin: cfg.zoneAmbiguityRelativeMargin,
              zoneAmbiguityAbsoluteMargin: cfg.zoneAmbiguityAbsoluteMargin,
              junctionAmbiguityRelativeMargin: cfg.junctionAmbiguityRelativeMargin,
              junctionAmbiguityAbsoluteMargin: cfg.junctionAmbiguityAbsoluteMargin,
            })
            if (epSigMatch && epInc) {
              epInc.localisation = epSigMatch
            }
          }
        } else if (existingInc && existingInc.status === 'active') {
          if (zs.internalState === 'Completed incident') {
            existingInc.status = 'recovered'
            existingInc.internalState = 'Completed incident'
            existingInc.recoveryStep = zs.recoveryStep ?? sample.step
          } else if (zs.internalState === 'Recovery') {
            existingInc.internalState = 'Recovery'
          }
        }
      }

      const rankedZones = [...zoneList]
        .map(zs => ({
          zone: zs.zone,
          channel: zs.worstPressureChannel,
          deficit: zs.maxDeficitM ?? 0,
          hasPressure: zs.maxDeficitM !== null,
          flowResidualLps: zs.flowResidualLps,
          cusum: zs.cusum,
          standardizedFlowResidual: zs.standardizedFlowResidual,
          internalState: zs.internalState,
          isLocalizedCandidate: zs.isLocalizedCandidate,
          isAnomalous: zs.isAnomalous,
        }))
        .sort(
          (a, b) =>
            Number(b.isLocalizedCandidate) - Number(a.isLocalizedCandidate) ||
            (b.cusum - a.cusum) ||
            ((b.flowResidualLps ?? -999) - (a.flowResidualLps ?? -999)) ||
            (b.deficit - a.deficit)
        )

      const pressureRanked = [...rankedZones].filter(z => z.hasPressure).sort((a, b) => b.deficit - a.deficit)
      const maxDeficitM = pressureRanked.length ? pressureRanked[0].deficit : null
      const spreadM = pressureRanked.length >= 2 ? pressureRanked[0].deficit - pressureRanked[1].deficit : null

      const flowExceeded = zoneList.some(zs => zs.flowExceeded)
      const pressureExceeded = zoneList.some(zs => zs.pressureExceeded)
      const cusumAlarmZones = zoneList.filter(zs => zs.cusumAlarm).map(zs => zs.zone)
      const sustainedCusumZones = zoneList.filter(zs => zs.sustainedCusum).map(zs => zs.zone)
      const topZone = rankedZones[0] ? zoneStats[rankedZones[0].zone] : null

      // Simultaneous global pulse check across functioning zones (never flipped by 1 offline sensor)
      const healthyActivePressureZones = zoneList.filter(zs => zs.allZonePressurePresent && zs.maxDeficitM !== null)
      const activePressuresExceeding = healthyActivePressureZones.filter(zs => zs.pressureExceeded).length
      const isUniformPulse =
        (healthyActivePressureZones.length >= 2 &&
          activePressuresExceeding === healthyActivePressureZones.length &&
          spreadM !== null &&
          spreadM <= cfg.uniformSpreadThresholdM &&
          maxDeficitM < 2 * calibration.pressureThresholdM &&
          sustainedCusumZones.length === 0) ||
        multiZoneAmbiguous

      const isAnomalous =
        zoneList.some(zs => zs.isAnomalous) ||
        zoneList.some(zs => zs.internalState === 'Temporary consumption pulse' || zs.internalState === 'Recovery')
      const isLocalizedLeakCandidate =
        !isUniformPulse &&
        zoneList.some(zs => zs.isLocalizedCandidate)

      const flowResidualLps =
        validFlowZoneCount > 0 ? Number(adjFlowResSum.toFixed(4)) : null

      stepDiagnostics.push({
        step: sample.step,
        baselineAvailable: Boolean(baseline),
        observedFlowLps: validFlowZoneCount > 0 ? Number(obsFlowSum.toFixed(4)) : null,
        expectedFlowLps: validFlowZoneCount > 0 ? Number(expFlowSum.toFixed(4)) : null,
        adjustedExpectedFlowLps: validFlowZoneCount > 0 ? Number(adjExpFlowSum.toFixed(4)) : null,
        flowResidualLps,
        topZoneFlowResidualLps: topZone?.flowResidualLps ?? null,
        topZoneId: topZone?.zone ?? null,
        topZoneInternalState: topZone?.internalState ?? 'Normal',
        topZoneAdjustedExpectedFlowLps: topZone?.adjustedExpectedFlowLps ?? null,
        topZoneObservedFlowLps: topZone?.observedFlowLps ?? null,
        topZoneExpectedFlowLps: topZone?.expectedFlowLps ?? null,
        topZoneCusum: topZone?.cusum ?? 0,
        topZoneStandardizedResidual: topZone?.standardizedFlowResidual ?? null,
        topZoneFlowThresholdLps: topZone?.flowThresholdLps ?? calibration.flowThresholdLps,
        topZoneSigmaFlowLps: topZone?.sigmaFlowLps ?? baseFlowSigma,
        cusumAlarmZones,
        sustainedCusumZones,
        multiZoneAmbiguous,
        zoneStats,
        sensorResiduals,
        rawSensorResiduals,
        sensorSigmas,
        pressureDeficitsM: pressureRanked.map(z => z.deficit),
        rankedZones,
        maxDeficitM,
        spreadM,
        flowExceeded,
        pressureExceeded,
        cusumTriggered: cusumAlarmZones.length > 0,
        isUniformPulse,
        isAnomalous,
        isLocalizedLeakCandidate,
        missingChannels,
      })
      continue
    }

    // Legacy 4-channel telemetry path (Q0, P1, P2, P3) preserved with Phase 3 temporal diagnostics
    const obsFlow = sample.flow_lps
    const expFlow = baseline?.flow_lps ?? null
    const flowResidualLps =
      baseline && isValidNumber(obsFlow) && isValidNumber(expFlow)
        ? Number((obsFlow - expFlow).toFixed(4))
        : null

    const prevLegacyCusum = zoneCusumStates.get('Q0') ?? createZoneCusumState('Q0', calibration.source)
    const rawLegacyCusum = advanceZoneCusum(prevLegacyCusum, {
      step: sample.step,
      residualLps: flowResidualLps,
      mu0: mu0Flow,
      sigma0: baseFlowSigma,
      calibrationSource: calibration.source,
      config: cfg,
    })

    const pressureDeficitsM = [0, 1, 2].map(idx => {
      const obs = sample.head_m[idx]
      const exp = baseline?.head_m?.[idx]
      return isValidNumber(obs) && isValidNumber(exp)
        ? Number((exp - obs).toFixed(4))
        : null
    })

    const validDeficits = pressureDeficitsM
      .map((deficit, idx) => ({ zone: ZONES[idx], channel: CHANNELS[idx + 1], deficit }))
      .filter(entry => entry.deficit !== null)

    const rankedZones = [...validDeficits].sort((a, b) => b.deficit - a.deficit)
    const maxDeficitM = rankedZones.length ? rankedZones[0].deficit : null
    const spreadM = rankedZones.length >= 2 ? rankedZones[0].deficit - rankedZones[1].deficit : null
    const allChannelsPresent = rankedZones.length === 3

    const flowExceeded = flowResidualLps !== null && flowResidualLps >= calibration.flowThresholdLps
    const pressureExceeded = maxDeficitM !== null && maxDeficitM >= calibration.pressureThresholdM
    const isUniformPulse =
      allChannelsPresent &&
      spreadM <= cfg.uniformSpreadThresholdM &&
      rankedZones[0].deficit < 2 * calibration.pressureThresholdM

    const prevLegacyTemporal = zoneTemporalStates.get('Q0') ?? createZoneTemporalState('Q0')
    const { temporal: nextLegacyTemporal, cusum: nextLegacyCusum } = advanceZoneTemporalState(
      prevLegacyTemporal,
      rawLegacyCusum,
      {
        step: sample.step,
        stepSeconds,
        residualLps: flowResidualLps,
        flowExceeded: flowExceeded && !isUniformPulse,
        pressureExceeded: pressureExceeded && !isUniformPulse,
        zoneAllPressurePresent: allChannelsPresent,
        missingFlow: flowResidualLps === null,
        config: {
          ...cfg,
          // Preserve legacy 2-of-3 localized threshold sensitivity on 4-channel IoT telemetry
          cusumMinConsecutiveSteps: cfg.persistenceRequired,
        },
      }
    )
    zoneCusumStates.set('Q0', nextLegacyCusum)
    zoneTemporalStates.set('Q0', nextLegacyTemporal)

    const isAnomalous = flowExceeded || pressureExceeded || nextLegacyCusum.thresholdCrossing
    const isLocalizedLeakCandidate =
      (flowExceeded || pressureExceeded || nextLegacyCusum.sustainedCrossing) &&
      !isUniformPulse &&
      (pressureExceeded || nextLegacyCusum.sustainedCrossing || (flowExceeded && !allChannelsPresent))

    if (isLocalizedLeakCandidate && rankedZones[0]?.zone && nextLegacyTemporal.confirmedLeakActive) {
      const lZone = rankedZones[0].zone
      const incKey = `${run}:${lZone}`
      const existing = preservedIncidentsMap.get(incKey)
      const onset = nextLegacyTemporal.firstAbnormalStep ?? sample.step
      if (!existing || existing.status === 'recovered') {
        const epSteps = stepDiagnostics.filter(d => d.step >= onset && d.isLocalizedLeakCandidate).map(d => d.step)
        if (!epSteps.includes(sample.step)) epSteps.push(sample.step)
        const epLitres = epSteps.reduce((acc, st) => {
          const r = st === sample.step ? flowResidualLps : (stepDiagnostics.find(d => d.step === st)?.flowResidualLps ?? 0)
          return acc + (r > 0 ? r * stepSeconds : 0)
        }, 0)
        preservedIncidentsMap.set(incKey, {
          run,
          zone: lZone,
          firstAbnormalStep: onset,
          firstDetectionStep: sample.step,
          estimatedOnsetStep: onset,
          lastAbnormalStep: sample.step,
          recoveryStep: null,
          status: 'active',
          internalState: 'Persistent abnormality',
          peakCusum: nextLegacyCusum.cusum,
          peakFlowResidualLps: flowResidualLps ?? 0,
          peakStandardizedResidual: nextLegacyCusum.standardizedResidual ?? 0,
          suspectedSteps: new Set(epSteps),
          lossLitres: Number(epLitres.toFixed(1)),
          reason: `Persistent localized excess (+${(flowResidualLps ?? 0).toFixed(2)} L/s).`,
        })
      } else {
        if (!existing.suspectedSteps.has(sample.step)) {
          existing.suspectedSteps.add(sample.step)
          if ((flowResidualLps ?? 0) > 0) existing.lossLitres = Number((existing.lossLitres + flowResidualLps * stepSeconds).toFixed(1))
        }
        existing.lastAbnormalStep = sample.step
        existing.peakCusum = Math.max(existing.peakCusum, nextLegacyCusum.cusum)
        existing.peakFlowResidualLps = Math.max(existing.peakFlowResidualLps, flowResidualLps ?? 0)
      }
    } else if (nextLegacyTemporal.internalState === 'Completed incident') {
      for (const inc of preservedIncidentsMap.values()) {
        if (inc.status === 'active') {
          inc.status = 'recovered'
          inc.internalState = 'Completed incident'
          inc.recoveryStep = nextLegacyTemporal.recoveryStep ?? sample.step
        }
      }
    }

    stepDiagnostics.push({
      step: sample.step,
      baselineAvailable: Boolean(baseline),
      observedFlowLps: obsFlow,
      expectedFlowLps: expFlow,
      adjustedExpectedFlowLps: expFlow,
      flowResidualLps,
      topZoneFlowResidualLps: flowResidualLps,
      topZoneId: rankedZones[0]?.zone ?? null,
      topZoneInternalState: nextLegacyTemporal.internalState,
      topZoneAdjustedExpectedFlowLps: expFlow,
      topZoneObservedFlowLps: obsFlow,
      topZoneExpectedFlowLps: expFlow,
      topZoneCusum: nextLegacyCusum.cusum,
      topZoneStandardizedResidual: nextLegacyCusum.standardizedResidual,
      topZoneFlowThresholdLps: calibration.flowThresholdLps,
      topZoneSigmaFlowLps: Number(baseFlowSigma.toFixed(4)),
      cusumAlarmZones: nextLegacyCusum.thresholdCrossing ? ['Q0'] : [],
      sustainedCusumZones: nextLegacyCusum.sustainedCrossing ? ['Q0'] : [],
      multiZoneAmbiguous: false,
      pressureDeficitsM,
      rankedZones,
      maxDeficitM,
      spreadM,
      flowExceeded,
      pressureExceeded,
      cusumTriggered: nextLegacyCusum.thresholdCrossing,
      isUniformPulse,
      isAnomalous,
      isLocalizedLeakCandidate,
      missingChannels: [
        ...(obsFlow === null ? ['Q0'] : []),
        ...[0, 1, 2].filter(idx => sample.head_m[idx] === null).map(idx => CHANNELS[idx + 1]),
      ],
    })
  }

  const cusumSummary = Object.fromEntries(
    [...zoneCusumStates.entries()].map(([z, st]) => [z, { ...st }])
  )
  const temporalSummary = Object.fromEntries(
    [...zoneTemporalStates.entries()].map(([z, st]) => {
      const { rollingWindow, ...rest } = st
      return [z, rest]
    })
  )

  const validDiagnostics = stepDiagnostics.filter(d => d.baselineAvailable && (d.flowResidualLps !== null || d.maxDeficitM !== null))
  if (!validDiagnostics.length) {
    return {
      run,
      status: 'Insufficient data',
      zone: null,
      alternative: null,
      confidence: null,
      lossLitres: null,
      financialImpactInr: null,
      costPerKlInr: refData.bwssb.avgCostPerKlInr,
      affectedNodes: null,
      priority: null,
      reason: 'No observations matched valid healthy baseline intervals.',
      calibration,
      baselineAdjustment: null,
      cusum: cusumSummary,
      temporalClassification: temporalSummary,
      statisticalEvidence: null,
      preservedIncidents: [],
      recoveryStatus: 'none',
      latestResiduals: stepDiagnostics.at(-1) ?? null,
      persistence: { anomalousInWindow: 0, windowSize: 0, required: cfg.persistenceRequired },
      missingChannels: stepDiagnostics.at(-1)?.missingChannels ?? [],
      missingIntervalCount,
      duplicateCount,
      invalidCount,
      localisationStatus: 'unavailable',
      localisationState: 'Insufficient evidence',
      localisationReason: 'No observations matched valid healthy baseline intervals.',
      historicalComparison: null,
      incidents: [],
      stepDiagnostics,
    }
  }

  // Mark suspected leakage steps using causal sliding persistence or confirmed Phase 3 temporal incidents
  const suspectedStepSet = new Set()
  for (let i = 0; i < validDiagnostics.length; i++) {
    const winStart = Math.max(0, i - cfg.persistenceWindow + 1)
    const win = validDiagnostics.slice(winStart, i + 1)
    const localizedHits = win.filter(d => d.isLocalizedLeakCandidate)
    const hasSustainedCusum = validDiagnostics[i].sustainedCusumZones?.length > 0
    if (localizedHits.length >= cfg.persistenceRequired) {
      for (const hit of localizedHits) {
        suspectedStepSet.add(hit.step)
      }
    } else if (hasSustainedCusum && validDiagnostics[i].isLocalizedLeakCandidate) {
      suspectedStepSet.add(validDiagnostics[i].step)
    }
  }
  for (const inc of preservedIncidentsMap.values()) {
    for (const st of inc.suspectedSteps) suspectedStepSet.add(st)
  }

  const latest = validDiagnostics.at(-1)
  const latestWindow = validDiagnostics.slice(-cfg.persistenceWindow)
  const anomalousInWindow = latestWindow.filter(d => d.isAnomalous).length
  const localizedInWindow = latestWindow.filter(d => d.isLocalizedLeakCandidate).length
  const uniformInWindow = latestWindow.filter(d => d.isAnomalous && d.isUniformPulse).length

  const rawPreservedIncidents = [...preservedIncidentsMap.values()]
  const activePreserved = rawPreservedIncidents.filter(inc => inc.status === 'active')
  const recoveredPreserved = rawPreservedIncidents.filter(inc => inc.status === 'recovered')

  const tempValues = Object.values(temporalSummary)
  const anyTemporaryPulse = tempValues.some(t => t.internalState === 'Temporary consumption pulse')
  const anyCandidate = tempValues.some(t => t.internalState === 'Candidate anomaly')
  const anyRecoveringLeak = tempValues.some(t => t.internalState === 'Recovery' && t.confirmedLeakActive)
  const anyRecoveredPulseDone = tempValues.some(t => !t.confirmedLeakActive && !t.hasUnconfirmedAnomaly && t.recoveryStep !== null)
  const anyZoneOnlineFlowLatest = latest.zoneStats
    ? Object.values(latest.zoneStats).some(z => !z.missingFlow && z.flowResidualLps !== null)
    : latest.flowResidualLps !== null
  const anyZoneValidFlowHistory = tempValues.some(t => t.validObservationCount >= 1)
  const noFlowSensorsAvailable = !anyZoneValidFlowHistory || (Boolean(latest.zoneStats) && !anyZoneOnlineFlowLatest)

  let status = 'Normal'
  let recoveryStatus = 'none'
  let reason = 'Flow and pressure residuals remain within calibrated healthy bounds.'

  if (noFlowSensorsAvailable && activePreserved.length === 0 && recoveredPreserved.length === 0) {
    status = 'Insufficient evidence'
    reason = 'Flow sensor observations are unavailable to reliably classify zone consumption versus leakage.'
  } else if (activePreserved.length > 0 || localizedInWindow >= cfg.persistenceRequired || anyRecoveringLeak) {
    status = 'Suspected leak'
    recoveryStatus = anyRecoveringLeak ? 'recovering' : 'active'
    const leadActive = activePreserved[0]
    const activeFlowRes = latest.zoneStats ? (latest.topZoneFlowResidualLps ?? latest.flowResidualLps) : latest.flowResidualLps
    const flowNote =
      activeFlowRes == null
        ? 'Inlet flow unavailable'
        : `Inlet flow difference ${activeFlowRes > 0 ? '+' : ''}${activeFlowRes.toFixed(2)} L/s`
    reason = leadActive
      ? `${leadActive.reason} (First detected step ${leadActive.firstDetectionStep}; onset est. step ${leadActive.estimatedOnsetStep}.)${activeFlowRes == null ? ' Inlet flow unavailable.' : ''}`
      : `Localized anomalies across ${localizedInWindow} of ${latestWindow.length} recent steps. ${flowNote}.`
    if (anyRecoveringLeak) {
      reason += ' Flow returning toward baseline; episode remains active pending full recovery verification.'
    }
  } else if (recoveredPreserved.length > 0) {
    status = 'Review needed'
    recoveryStatus = 'recovered'
    const leadRec = recoveredPreserved[0]
    reason =
      `Completed incident: earlier suspected leak in Zone ${leadRec.zone} (steps ${leadRec.firstAbnormalStep}–${leadRec.lastAbnormalStep}, detected step ${leadRec.firstDetectionStep}) ` +
      `recovered at step ${leadRec.recoveryStep}; ${leadRec.lossLitres} L preserved in run history.`
  } else if (
    latest.multiZoneAmbiguous ||
    (latest.isAnomalous && uniformInWindow >= cfg.persistenceRequired) ||
    anyTemporaryPulse ||
    anyCandidate ||
    (latest.isAnomalous && anomalousInWindow >= 1) ||
    latest.cusumTriggered
  ) {
    status = 'Review needed'
    if (latest.multiZoneAmbiguous || uniformInWindow >= cfg.persistenceRequired || latest.isUniformPulse) {
      reason =
        'Synchronized excess flow or near-uniform pressure drops across zones suggest a tank refill or common demand shift; awaiting localized evidence.'
    } else if (anyTemporaryPulse) {
      recoveryStatus = 'recovering'
      reason =
        'Temporary consumption pulse returning toward healthy baseline; CUSUM damped to prevent repeated false alerts.'
    } else {
      reason =
        `Candidate anomaly (${latest.topZoneId ? 'Zone ' + latest.topZoneId + ', ' : ''}${anomalousInWindow} of ${latestWindow.length} recent steps; CUSUM ${latest.topZoneCusum.toFixed(2)}); awaiting persistence.`
    }
  } else if (anyRecoveredPulseDone) {
    recoveryStatus = 'recovered_pulse'
    reason = 'Temporary consumption pulse recovered cleanly back to healthy baseline.'
  }

  // Missing channels observed across active window or latest step
  const missingChannelSet = new Set()
  for (const d of latestWindow) {
    for (const ch of d.missingChannels) missingChannelSet.add(ch)
  }
  const missingChannels = [...missingChannelSet]
  if (missingChannels.length && status !== 'Normal') {
    reason += ` Missing channel(s): ${missingChannels.join(', ')}.`
  }

  // Phase 4 Hydraulic Localisation: noise-weighted standardized residuals + uncertainty analysis
  let zone = null
  let alternative = null
  const confidence = null // Never fabricate confidence percentages
  let localisationStatus = 'unavailable'
  let localisationState =
    status === 'Normal'
      ? 'Normal'
      : status === 'Insufficient evidence' || status === 'Insufficient data'
        ? 'Insufficient evidence'
        : 'Ambiguous location'
  let localisationReason =
    status === 'Normal'
      ? 'Normal operation — no active leak localisation.'
      : status === 'Insufficient evidence' || status === 'Insufficient data'
        ? 'Insufficient valid sensor observations for hydraulic localisation.'
        : 'Awaiting distinguishable localized hydraulic evidence.'
  let marginM = null
  let relativeMargin = null
  let bestDistance = null
  let secondZoneDistance = null
  let healthyDistance = null
  let dFlow = null
  let dPressure = null
  let dOverall = null
  let usableSensorCount = null
  let missingObservedChannels = []
  let junctionAmbiguous = false
  let secondNodeInZone = null
  let junctionMargin = null
  let stepsAggregated = []
  let zoneRankings = []
  let candidateId = null
  let candidateNode = null
  let signatureRmse = null

  const hasActiveStepResidual =
    Math.abs(latest.topZoneFlowResidualLps ?? latest.flowResidualLps ?? 0) > 0.01 ||
    (latest.maxDeficitM ?? 0) >= calibration.pressureThresholdM

  const hasLocalizedSignal =
    latest.rankedZones.length >= 1 &&
    !latest.isUniformPulse &&
    ((latest.maxDeficitM ?? 0) >= calibration.pressureThresholdM ||
      latest.cusumTriggered ||
      anyTemporaryPulse ||
      anyCandidate ||
      (latest.flowExceeded && missingChannels.length > 0))

  function applySignatureMatch(sigMatch, { isTentative = false, isRecovered = false } = {}) {
    if (!sigMatch?.best) return false
    zone = sigMatch.best.zone
    alternative = sigMatch.alternate?.zone ?? null
    candidateId = sigMatch.best.candidateId
    candidateNode = sigMatch.best.nodeId
    signatureRmse = Number(sigMatch.best.distance.toFixed(4))
    bestDistance = Number(sigMatch.best.distance.toFixed(4))
    secondZoneDistance = sigMatch.alternate ? Number(sigMatch.alternate.distance.toFixed(4)) : null
    marginM = sigMatch.absoluteMargin
    relativeMargin = sigMatch.relativeMargin
    healthyDistance = sigMatch.healthyDistance
    dFlow = sigMatch.best.dFlow
    dPressure = sigMatch.best.dPressure
    dOverall = sigMatch.best.dOverall
    usableSensorCount = sigMatch.usableSensorCount
    missingObservedChannels = sigMatch.missingObservedChannels ?? []
    junctionAmbiguous = Boolean(sigMatch.junctionAmbiguous)
    secondNodeInZone = sigMatch.secondNodeInZone ?? null
    junctionMargin = sigMatch.junctionMargin
    stepsAggregated = sigMatch.stepsAggregated ?? [latest.step]
    zoneRankings = sigMatch.zoneRankings ?? []
    localisationStatus = 'signature_matched'
    localisationState = isTentative && sigMatch.localisationState === 'Probable zone'
      ? 'Ambiguous location'
      : sigMatch.localisationState
    localisationReason = isRecovered
      ? `Preserved episode localisation (steps ${recoveredPreserved[0].firstAbnormalStep}–${recoveredPreserved[0].lastAbnormalStep}): ${sigMatch.localisationReason}`
      : isTentative
        ? `Tentative (inconclusive, awaiting persistence): ${sigMatch.localisationReason}`
        : sigMatch.localisationReason
    return true
  }

  const activeEpisodicMatch = activePreserved[0]?.localisation ?? null
  const recoveredEpisodicMatch = recoveredPreserved[0]?.localisation ?? null

  if (status === 'Suspected leak') {
    if (activeEpisodicMatch) {
      applySignatureMatch(activeEpisodicMatch)
    } else if (digitalTwin?.signaturesByStep && hasActiveStepResidual) {
      const singleSig = matchPressureSignature({
        step: latest.step,
        observedResiduals: latest.sensorResiduals ?? null,
        channelSigmas: latest.sensorSigmas ?? null,
        sensorCatalog,
        flowResidualLps: latest.flowResidualLps,
        pressureDeficitsM: latest.pressureDeficitsM,
        signaturesByStep: digitalTwin.signaturesByStep,
        flowNoiseSdLps: modelFlowNoiseSd,
        pressureNoiseSdM: modelPressNoiseSd,
        zoneAmbiguityRelativeMargin: cfg.zoneAmbiguityRelativeMargin,
        zoneAmbiguityAbsoluteMargin: cfg.zoneAmbiguityAbsoluteMargin,
        junctionAmbiguityRelativeMargin: cfg.junctionAmbiguityRelativeMargin,
        junctionAmbiguityAbsoluteMargin: cfg.junctionAmbiguityAbsoluteMargin,
      })
      applySignatureMatch(singleSig)
    }

    if (!zone) {
      if (activePreserved.length > 0) {
        zone = activePreserved[0].zone
        alternative = latest.rankedZones.find(r => r.zone !== zone)?.zone ?? null
        marginM = latest.spreadM
        localisationStatus = 'provisional'
        localisationState = alternative ? 'Probable zone' : 'Ambiguous location'
        localisationReason = `Provisional localisation in Zone ${zone} from residual flow/pressure ranking (hydraulic signature table unavailable).`
      } else if (latest.rankedZones.length >= 1) {
        zone = latest.rankedZones[0].zone
        alternative = latest.rankedZones[1]?.zone ?? null
        marginM = latest.spreadM
        localisationStatus = 'provisional'
        localisationState = latest.rankedZones.length >= 2 && !missingChannels.length ? 'Probable zone' : 'Ambiguous location'
        localisationReason = `Provisional localisation in Zone ${zone} from available sensor residuals.`
      }
    }
  } else if (status === 'Review needed' && recoveredPreserved.length > 0) {
    if (!applySignatureMatch(recoveredEpisodicMatch, { isRecovered: true })) {
      zone = recoveredPreserved[0].zone
      localisationStatus = 'provisional'
      localisationState = 'Probable zone'
      localisationReason = `Preserved completed leak incident zone (${zone}); episode recovered at step ${recoveredPreserved[0].recoveryStep}.`
    }
  } else if (
    status === 'Review needed' &&
    !latest.multiZoneAmbiguous &&
    !latest.isUniformPulse &&
    hasLocalizedSignal &&
    hasActiveStepResidual
  ) {
    const tentativeMatch = digitalTwin?.signaturesByStep
      ? matchPressureSignature({
          step: latest.step,
          observedResiduals: latest.sensorResiduals ?? null,
          channelSigmas: latest.sensorSigmas ?? null,
          sensorCatalog,
          flowResidualLps: latest.flowResidualLps,
          pressureDeficitsM: latest.pressureDeficitsM,
          signaturesByStep: digitalTwin.signaturesByStep,
          flowNoiseSdLps: modelFlowNoiseSd,
          pressureNoiseSdM: modelPressNoiseSd,
          zoneAmbiguityRelativeMargin: cfg.zoneAmbiguityRelativeMargin,
          zoneAmbiguityAbsoluteMargin: cfg.zoneAmbiguityAbsoluteMargin,
          junctionAmbiguityRelativeMargin: cfg.junctionAmbiguityRelativeMargin,
          junctionAmbiguityAbsoluteMargin: cfg.junctionAmbiguityAbsoluteMargin,
        })
      : null
    if (!applySignatureMatch(tentativeMatch, { isTentative: true }) && latest.rankedZones.length >= 1) {
      zone = latest.rankedZones[0].zone
      alternative = latest.rankedZones[1]?.zone ?? null
      marginM = latest.spreadM
      localisationStatus = 'provisional'
      localisationState = 'Ambiguous location'
      localisationReason = `Tentative (inconclusive, awaiting persistence): Zone ${zone} leads current residual ranking.`
    }
  } else if (status === 'Review needed' && (latest.multiZoneAmbiguous || latest.isUniformPulse)) {
    localisationStatus = 'unavailable'
    localisationState = 'Ambiguous location'
    localisationReason =
      'Multiple zones show concurrent deviations consistent with common demand or ambiguous disturbance; no single location inferred.'
  }

  // Water loss estimation: discrete sum over valid non-terminal intervals only
  const suspectedSteps = validDiagnostics.filter(
    d => suspectedStepSet.has(d.step) && (terminalStep === null || d.step < terminalStep)
  )
  let lossLitres = null
  let rawLossLitres = null
  let scoringWindowLossLitres = null
  let validFlowIntervals = 0
  let missingFlowIntervals = 0
  let flowGapSteps = []
  let observedDurationSec = 0
  let dataCoveragePct = null
  let meanSuspectedExcessLps = null
  const primaryPreserved = activePreserved.find(inc => inc.zone === zone) ?? activePreserved[0] ?? recoveredPreserved[0] ?? null

  if (status === 'Suspected leak' || recoveredPreserved.length > 0) {
    if (latest.zoneStats && primaryPreserved && primaryPreserved.lossLitres != null) {
      rawLossLitres = primaryPreserved.rawLossLitres ?? primaryPreserved.lossLitres
      lossLitres = primaryPreserved.lossLitres
      scoringWindowLossLitres = primaryPreserved.scoringWindowLossLitres ?? null
      validFlowIntervals = primaryPreserved.validFlowIntervals ?? (primaryPreserved.suspectedSteps.size || 1)
      missingFlowIntervals = primaryPreserved.missingFlowIntervals ?? 0
      flowGapSteps = primaryPreserved.flowGapSteps ?? []
      observedDurationSec = primaryPreserved.observedDurationSec ?? validFlowIntervals * stepSeconds
      dataCoveragePct = primaryPreserved.dataCoveragePct ?? 100
      meanSuspectedExcessLps = validFlowIntervals > 0 ? rawLossLitres / observedDurationSec : null
    } else if (suspectedSteps.length > 0) {
      const resMap = new Map()
      for (const d of suspectedSteps) {
        const zRes =
          d.zoneStats && zone && d.zoneStats[zone]
            ? d.zoneStats[zone].flowResidualLps
            : d.flowResidualLps
        resMap.set(d.step, zRes)
      }
      const volStats = integrateWaterLoss({
        steps: suspectedSteps.map(d => d.step),
        residualByStep: resMap,
        intervalSeconds: stepSeconds,
        terminalStep,
        comparisonWindow,
      })
      rawLossLitres = volStats.rawLossLitres
      lossLitres = volStats.lossLitres
      scoringWindowLossLitres = volStats.scoringWindowLossLitres
      validFlowIntervals = volStats.validFlowIntervals
      missingFlowIntervals = volStats.missingFlowIntervals
      flowGapSteps = volStats.flowGapSteps
      observedDurationSec = volStats.observedDurationSec
      dataCoveragePct = volStats.dataCoveragePct
      meanSuspectedExcessLps =
        rawLossLitres !== null && observedDurationSec > 0 ? rawLossLitres / observedDurationSec : null
    }
  }

  const financial = rawLossLitres !== null ? estimateFinancialImpactInr(rawLossLitres, refData) : null
  const primaryZoneExcess =
    zone && latest.zoneStats?.[zone]?.flowResidualLps > 0
      ? latest.zoneStats[zone].flowResidualLps
      : latest.zoneStats
        ? (latest.topZoneFlowResidualLps > 0 ? latest.topZoneFlowResidualLps : null)
        : (latest.flowResidualLps > 0 ? latest.flowResidualLps : null)
  const excessForComparison =
    meanSuspectedExcessLps ?? (status !== 'Normal' ? primaryZoneExcess : null)
  const historicalComparison =
    status !== 'Normal' && excessForComparison !== null
      ? compareToHistoricalLeakage(excessForComparison, refData)
      : null

  // Hydraulic impact: join healthy_node_heads.csv & candidate_node_heads.csv across flagged interval starts
  let affectedNodes = null
  let affectedNodeIds = []
  let impactSource = 'unavailable'
  let impactAvailable = false
  let impactStatus = 'unknown_unavailable'
  let impactExplanation = 'Hydraulic impact unavailable.'
  let minHealthyHeadM = null
  let minCandidateHeadM = null
  let maxPressureDeficitM = null
  let pressureGapSteps = []
  let pressureCoveragePct = null
  let validServiceIntervals = 0
  let impactRange = null

  const hasHeadTables =
    digitalTwin?.healthyNodeHeadsByStep?.size > 0 &&
    digitalTwin?.candidateNodeHeadsByCandidate?.size > 0
  const impactFlaggedSteps = suspectedSteps.map(d => d.step)

  if (
    (status === 'Suspected leak' || recoveredPreserved.length > 0) &&
    candidateId &&
    hasHeadTables
  ) {
    const impact = computeHydraulicImpact({
      healthyNodeHeadsByStep: digitalTwin.healthyNodeHeadsByStep,
      candidateNodeHeadsByCandidate: digitalTwin.candidateNodeHeadsByCandidate,
      candidateId,
      flaggedSteps: impactFlaggedSteps,
      serviceThresholdM,
      terminalStep,
    })
    if (impact) {
      affectedNodes = impact.affectedNodeCount
      affectedNodeIds = impact.affectedNodeIds
      impactAvailable = impact.impactAvailable
      impactStatus = impact.impactStatus
      impactExplanation = impact.impactExplanation
      minHealthyHeadM = impact.minHealthyHeadM
      minCandidateHeadM = impact.minCandidateHeadM
      maxPressureDeficitM = impact.maxPressureDeficitM
      pressureGapSteps = impact.pressureGapSteps
      pressureCoveragePct = impact.pressureCoveragePct
      validServiceIntervals = impact.validServiceIntervals
      impactSource = impact.impactAvailable ? 'wntr_node_heads' : 'unavailable_incomplete_node_heads'
    }
    if (localisationState === 'Ambiguous location' || junctionAmbiguous) {
      const plausibleCids = [
        candidateId,
        secondNodeInZone?.candidateId,
        ...zoneRankings.slice(0, 2).map(zr => zr.candidateId),
      ]
      impactRange = computeAmbiguousImpactRange({
        healthyNodeHeadsByStep: digitalTwin.healthyNodeHeadsByStep,
        candidateNodeHeadsByCandidate: digitalTwin.candidateNodeHeadsByCandidate,
        candidateIds: plausibleCids,
        flaggedSteps: impactFlaggedSteps,
        serviceThresholdM,
        terminalStep,
      })
    }
  } else if ((status === 'Suspected leak' || recoveredPreserved.length > 0) && digitalTwin) {
    impactSource = 'unavailable_citywide_node_heads'
    impactStatus = 'unknown_unavailable'
    impactExplanation = 'Citywide node-head tables unavailable for modelled threshold evaluation.'
  } else if (zone && network?.geojson?.features?.length && !digitalTwin) {
    const zoneNodeCount = network.geojson.features.filter(
      f => f?.geometry?.type === 'Point' && f?.properties?.zone === zone
    ).length
    if (zoneNodeCount > 0) {
      affectedNodes = zoneNodeCount
      impactSource = 'loaded_network_zone_nodes'
      impactAvailable = true
      impactStatus = 'loaded_network_zone_nodes'
      impactExplanation = `${zoneNodeCount} modelled zone node(s) in static network map.`
    }
  }

  const incidentInputs =
    rawPreservedIncidents.length > 0
      ? rawPreservedIncidents.map(inc => {
          const isFocusZone = inc.zone === zone
          const incRawLoss = inc.rawLossLitres ?? inc.lossLitres
          const incFin = incRawLoss != null ? estimateFinancialImpactInr(incRawLoss, refData) : null
          return {
            run: inc.run,
            zone: inc.zone,
            lossLitres: inc.lossLitres,
            scoringWindowLossLitres: inc.scoringWindowLossLitres ?? null,
            affectedNodes: isFocusZone ? affectedNodes : null,
            affectedNodeIds: isFocusZone ? affectedNodeIds : [],
            impactAvailable: isFocusZone ? impactAvailable : false,
            impactStatus: isFocusZone ? impactStatus : 'unknown_unavailable',
            impactExplanation: isFocusZone ? impactExplanation : 'Hydraulic head impact evaluated for primary localised incident.',
            minCandidateHeadM: isFocusZone ? minCandidateHeadM : null,
            maxPressureDeficitM: isFocusZone ? maxPressureDeficitM : null,
            pressureCoveragePct: isFocusZone ? pressureCoveragePct : null,
            pressureGapSteps: isFocusZone ? pressureGapSteps : [],
            validFlowIntervals: inc.validFlowIntervals ?? (inc.suspectedSteps?.size || 0),
            missingFlowIntervals: inc.missingFlowIntervals ?? 0,
            flowGapSteps: inc.flowGapSteps ?? [],
            observedDurationSec: inc.observedDurationSec ?? ((inc.suspectedSteps?.size || 0) * stepSeconds),
            dataCoveragePct: inc.dataCoveragePct ?? 100,
            localisationState: isFocusZone ? localisationState : (inc.localisation?.localisationState ?? 'Probable zone'),
            candidateId: isFocusZone ? candidateId : (inc.localisation?.best?.candidateId ?? null),
            status: inc.status,
            internalState: inc.internalState,
            firstAbnormalStep: inc.firstAbnormalStep,
            firstDetectionStep: inc.firstDetectionStep,
            estimatedOnsetStep: inc.estimatedOnsetStep,
            lastAbnormalStep: inc.lastAbnormalStep,
            recoveryStep: inc.recoveryStep,
            peakCusum: inc.peakCusum,
            reason: inc.reason,
            suspectedSteps: [...inc.suspectedSteps].sort((a, b) => a - b),
            financialImpactInr: incFin ? Number(incFin.costInr.toFixed(2)) : null,
          }
        })
      : status === 'Suspected leak' && zone && lossLitres !== null
        ? [
            {
              run,
              zone,
              lossLitres,
              scoringWindowLossLitres,
              affectedNodes,
              affectedNodeIds,
              impactAvailable,
              impactStatus,
              impactExplanation,
              minCandidateHeadM,
              maxPressureDeficitM,
              pressureCoveragePct,
              pressureGapSteps,
              validFlowIntervals,
              missingFlowIntervals,
              flowGapSteps,
              observedDurationSec,
              dataCoveragePct,
              localisationState,
              candidateId,
              status: 'active',
              internalState: 'Persistent abnormality',
              firstAbnormalStep: suspectedSteps[0]?.step ?? latest.step,
              firstDetectionStep: latest.step,
              estimatedOnsetStep: suspectedSteps[0]?.step ?? latest.step,
              lastAbnormalStep: latest.step,
              recoveryStep: null,
              reason,
              step: latest.step,
              financialImpactInr: financial ? Number(financial.costInr.toFixed(2)) : null,
            },
          ]
        : []

  const incidents = incidentInputs.length ? computeIncidentPriorityQueue(incidentInputs, cfg) : []

  const activeZoneKey = zone && latest.zoneStats?.[zone] ? zone : latest.topZoneId
  const focusZoneStat = activeZoneKey && latest.zoneStats?.[activeZoneKey] ? latest.zoneStats[activeZoneKey] : null
  const focusCusum =
    (activeZoneKey && cusumSummary[activeZoneKey]) ||
    cusumSummary.Q0 ||
    Object.values(cusumSummary).sort((a, b) => b.cusum - a.cusum)[0] ||
    null
  const focusTemporal =
    (activeZoneKey && temporalSummary[activeZoneKey]) ||
    temporalSummary.Q0 ||
    Object.values(temporalSummary).sort((a, b) => b.consecutiveAbnormalCount - a.consecutiveAbnormalCount)[0] ||
    null

  const baselineAdjustment = latest.zoneStats
    ? {
        applied: Boolean(focusZoneStat?.demandAdjusted),
        method: 'causal_leave_one_out_peer_median',
        zone: focusZoneStat?.zone ?? null,
        factor: focusZoneStat?.adjustmentFactor ?? 1,
        expectedFlowLps: focusZoneStat?.expectedFlowLps ?? latest.expectedFlowLps,
        adjustedExpectedFlowLps: focusZoneStat?.adjustedExpectedFlowLps ?? latest.adjustedExpectedFlowLps,
        adjustmentUncertaintyLps: focusZoneStat?.adjustmentUncertaintyLps ?? 0,
      }
    : {
        applied: false,
        method: 'single_inlet_unadjusted',
        zone: null,
        factor: 1,
        expectedFlowLps: latest.expectedFlowLps,
        adjustedExpectedFlowLps: latest.expectedFlowLps,
        adjustmentUncertaintyLps: 0,
      }

  const statisticalEvidence = {
    focusZone: focusCusum?.zone ?? null,
    internalState: primaryPreserved?.internalState ?? focusTemporal?.internalState ?? 'Normal',
    recoveryStatus,
    observedFlowLps: focusZoneStat?.observedFlowLps ?? latest.observedFlowLps,
    expectedFlowLps: focusZoneStat?.expectedFlowLps ?? latest.expectedFlowLps,
    adjustedExpectedFlowLps: focusZoneStat?.adjustedExpectedFlowLps ?? latest.adjustedExpectedFlowLps,
    flowResidualLps: focusZoneStat?.flowResidualLps ?? latest.flowResidualLps,
    rollingMeanResidualLps: focusTemporal?.rollingMeanResidualLps ?? null,
    rollingResidualSdLps: focusTemporal?.rollingResidualSdLps ?? null,
    positiveResidualPersistence: focusTemporal?.positiveResidualPersistence ?? 0,
    sustainedExcessDurationSec: focusTemporal?.sustainedExcessDurationSec ?? 0,
    consecutiveAbnormalCount: focusTemporal?.consecutiveAbnormalCount ?? 0,
    validObservationCount: focusTemporal?.validObservationCount ?? 0,
    recoveryStreak: focusTemporal?.recoveryStreak ?? 0,
    recoveryStep: primaryPreserved?.recoveryStep ?? focusTemporal?.recoveryStep ?? null,
    firstDetectionStep: primaryPreserved?.firstDetectionStep ?? null,
    estimatedOnsetStep: primaryPreserved?.estimatedOnsetStep ?? null,
    pressureDeficitM: focusZoneStat?.maxDeficitM ?? latest.maxDeficitM,
    adaptiveFlowThresholdLps: focusZoneStat?.flowThresholdLps ?? calibration.flowThresholdLps,
    adaptivePressureThresholdM: calibration.pressureThresholdM,
    robustSigmaFlowLps: focusZoneStat?.sigmaFlowLps ?? calibration.robustSigmaFlowLps,
    robustSigmaPressureM: calibration.robustSigmaPressureM,
    standardizedFlowResidual: focusCusum?.standardizedResidual ?? null,
    cusumValue: focusCusum?.cusum ?? 0,
    cusumPeak: primaryPreserved?.peakCusum ?? focusCusum?.peakCusum ?? 0,
    cusumH: cfg.cusumH,
    cusumK: cfg.cusumK,
    cusumThresholdCrossing: Boolean(focusCusum?.thresholdCrossing),
    cusumSustainedCrossing: Boolean(focusCusum?.sustainedCrossing),
    cusumFirstAlarmStep: focusCusum?.firstAlarmStep ?? null,
    cusumConsecutiveValidSteps: focusCusum?.consecutiveValidSteps ?? 0,
    cusumAlarmZones: latest.cusumAlarmZones ?? [],
    multiZoneAmbiguous: Boolean(latest.multiZoneAmbiguous),
    calibrationMode: calibration.mode,
    calibrationSource: calibration.source,
    calibrationSampleCount: calibration.sampleCount,
  }

  return {
    run,
    status,
    zone,
    alternative,
    candidateId,
    candidateNode,
    signatureRmse,
    confidence,
    rawLossLitres,
    lossLitres,
    scoringWindowLossLitres,
    validFlowIntervals,
    missingFlowIntervals,
    flowGapSteps,
    observedDurationSec,
    dataCoveragePct,
    stepSeconds,
    terminalStep,
    lossEstimatorNote:
      lossLitres !== null
        ? 'Estimated unexplained feeder excess = sum(max(0, rQ) * dt) over valid non-terminal intervals; discrete positive clamping can introduce slight upward bias under sensor noise and differs from solver physical leak discharge.'
        : null,
    financialImpactInr: financial ? Number(financial.costInr.toFixed(2)) : null,
    costPerKlInr: refData.bwssb.avgCostPerKlInr,
    financialLabel: financial?.label ?? null,
    affectedNodes,
    affectedNodeIds,
    impactSource,
    impactAvailable,
    impactStatus,
    impactExplanation,
    minHealthyHeadM,
    minCandidateHeadM,
    maxPressureDeficitM,
    pressureGapSteps,
    pressureCoveragePct,
    validServiceIntervals,
    impactRange,
    serviceThresholdM,
    priority: incidents[0]?.priority ?? null,
    reason,
    calibration,
    baselineAdjustment,
    cusum: cusumSummary,
    temporalClassification: temporalSummary,
    statisticalEvidence,
    preservedIncidents: incidents,
    recoveryStatus,
    latestResiduals: latest,
    persistence: {
      anomalousInWindow,
      localizedInWindow,
      consecutiveAbnormalCount: focusTemporal?.consecutiveAbnormalCount ?? localizedInWindow,
      sustainedExcessDurationSec: focusTemporal?.sustainedExcessDurationSec ?? localizedInWindow * stepSeconds,
      rollingMeanResidualLps: focusTemporal?.rollingMeanResidualLps ?? null,
      positiveResidualPersistence: focusTemporal?.positiveResidualPersistence ?? 0,
      windowSize: latestWindow.length,
      required: cfg.persistenceRequired,
      suspectedIntervalCount: suspectedSteps.length,
    },
    missingChannels,
    missingIntervalCount,
    duplicateCount,
    invalidCount,
    localisationStatus,
    localisationState,
    localisationReason,
    localisationMarginM: marginM !== null ? Number(marginM.toFixed(4)) : null,
    localisationRelativeMargin: relativeMargin,
    bestDistance,
    secondZoneDistance,
    healthyDistance,
    dFlow,
    dPressure,
    dOverall,
    usableSensorCount,
    missingObservedChannels,
    junctionAmbiguous,
    secondNodeInZone,
    junctionMargin,
    stepsAggregated,
    zoneRankings,
    historicalComparison,
    incidents,
    stepDiagnostics,
  }
}

/**
 * Evaluate frozen predictions against independent revealed ground truth.
 * Returns null if independent ground truth or predictions are missing.
 */
export function evaluatePredictions(predictions, truthRows) {
  if (!Array.isArray(predictions) || !Array.isArray(truthRows) || !predictions.length || !truthRows.length) {
    return null
  }

  const predByRun = new Map(predictions.filter(p => p?.run).map(p => [String(p.run), p]))
  const truthByRun = new Map(truthRows.filter(t => t?.run).map(t => [String(t.run), t]))

  const matched = []
  for (const [run, truth] of truthByRun.entries()) {
    const pred = predByRun.get(run)
    if (pred) matched.push({ run, pred, truth })
  }
  if (!matched.length) return null

  let tp = 0
  let tn = 0
  let fp = 0
  let fn = 0
  let zoneCorrect = 0
  const delaysMin = []
  const volumeErrors = []

  const safeRatio = (num, den) => (den > 0 ? Number((num / den).toFixed(4)) : null)

  for (const { pred, truth } of matched) {
    const isActualLeak = Boolean(
      truth.is_leak === true || truth.is_leak === 1 || String(truth.is_leak).toLowerCase() === 'true'
    )
    const predictedLeak =
      typeof pred.predicted_is_leak === 'boolean'
        ? pred.predicted_is_leak
        : String(pred.predicted_is_leak ?? '').toLowerCase() === 'true' || pred.status === 'Suspected leak'
    const truthZone = truth.actual_zone || truth.true_zone || truth.zone || ''
    const predZone = pred.predicted_zone ?? pred.zone
    const truthOnset = truth.leak_onset_step ?? truth.leak_start_step ?? truth.onset_step
    const detStep = pred.first_detection_step ?? pred.detect_step
    const truthLoss = truth.solver_leak_volume_l ?? truth.true_loss_litres ?? truth.true_litres_30min
    const estLoss = pred.estimated_loss_litres ?? pred.lossLitres

    if (isActualLeak) {
      if (predictedLeak) {
        tp++
        if (truthZone && predZone === truthZone) zoneCorrect++
      } else {
        fn++
      }
      if (
        detStep != null &&
        truthOnset != null &&
        Number.isFinite(Number(detStep)) &&
        Number.isFinite(Number(truthOnset))
      ) {
        delaysMin.push((Number(detStep) - Number(truthOnset)) * 5)
      }
      if (
        estLoss != null &&
        truthLoss != null &&
        Number.isFinite(Number(estLoss)) &&
        Number.isFinite(Number(truthLoss))
      ) {
        volumeErrors.push(Math.abs(Number(estLoss) - Number(truthLoss)))
      }
    } else {
      if (predictedLeak) fp++
      else tn++
    }
  }

  const totalLeakRuns = tp + fn
  const totalNonLeakRuns = tn + fp
  const medDelay = median(delaysMin)
  const volMae = volumeErrors.length ? mean(volumeErrors) : null
  const accuracy = safeRatio(tp + tn, tp + tn + fp + fn)
  const precision = safeRatio(tp, tp + fp)
  const recall = safeRatio(tp, tp + fn)
  const f1 = safeRatio(2 * tp, 2 * tp + fp + fn)
  const falsePositiveRate = safeRatio(fp, fp + tn)

  return {
    matchedRuns: matched.length,
    totalTruthRuns: truthByRun.size,
    hits: tp,
    totalLeakRuns,
    falseAlarms: fp,
    totalNonLeakRuns,
    confusionMatrix: { tp, tn, fp, fn },
    accuracy,
    precision,
    recall,
    f1,
    falsePositiveRate,
    specificity: safeRatio(tn, tn + fp),
    falseNegativeRate: safeRatio(fn, fn + tp),
    zoneCorrect,
    zoneAccuracyPct: tp > 0 ? Number(((zoneCorrect / tp) * 100).toFixed(1)) : null,
    endToEndZoneRecallPct: totalLeakRuns > 0 ? Number(((zoneCorrect / totalLeakRuns) * 100).toFixed(1)) : null,
    medianDelayMin: medDelay !== null ? Number(medDelay.toFixed(1)) : null,
    volumeMaeLitres: volMae !== null ? Number(volMae.toFixed(1)) : null,
  }
}
