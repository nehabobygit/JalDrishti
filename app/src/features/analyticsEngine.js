import {
  compareToHistoricalLeakage,
  estimateFinancialImpactInr,
  referenceData,
} from './referenceData.js'
import {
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
  cusumK: 0.5, // Targets >= 1.0 sigma0 sustained shift (0.06 L/s in citywide model)
  cusumH: 4.0, // Decision boundary on upper standardized CUSUM
  cusumMinConsecutiveSteps: 2, // Prevents single-step spikes from self-confirming leaks
  cusumMaxGapSteps: 2, // Resets accumulator across >= 2 missed steps or consecutive outages
  minPeerZonesForAdjustment: 4, // Minimum valid peer zones for leave-one-out demand ratio
  fallbackFlowNoiseSdLps: 0.06, // Verified from citywide model_assumptions.json
  fallbackPressureNoiseSdM: 0.08, // Verified from citywide model_assumptions.json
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
    const peerRatios = []
    const peerExpectedFlows = []

    for (const peerZone of zones) {
      if (peerZone === targetZone) continue
      const pObs = zoneObservedFlow.get(peerZone)
      const pExp = zoneExpectedFlow.get(peerZone)
      if (isValidNumber(pObs) && isFiniteReal(pExp) && pExp > 0) {
        const ratio = pObs / pExp
        if (ratio >= 0.25 && ratio <= 4.0) {
          peerRatios.push(ratio)
          peerExpectedFlows.push(pExp)
        }
      }
    }

    if (!isFiniteReal(expFlow) || expFlow <= 0) {
      result.set(targetZone, {
        zone: targetZone,
        adjusted: false,
        factor: 1,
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
        factor: 1,
        expectedFlowLps: Number(expFlow.toFixed(4)),
        adjustedExpectedFlowLps: Number(expFlow.toFixed(4)),
        adjustmentSigmaLps: 0,
        peerZoneCount: peerRatios.length,
        uncertaintyNote: `Only ${peerRatios.length}/${cfg.minPeerZonesForAdjustment} peer zones active; unadjusted baseline retained.`,
      })
      continue
    }

    const { median: factor, mad } = medianAbsoluteDeviation(peerRatios)
    const scaleSpread = mad !== null ? cfg.madScaleFactor * mad : 0
    const peerExpMedian = median(peerExpectedFlows) ?? 1.0
    const theoreticalMedianSd =
      peerExpMedian > 0 ? (1.253 * sigmaFlowBaseLps) / (peerExpMedian * Math.sqrt(peerRatios.length)) : 0
    const ratioUncertainty = Math.max(scaleSpread, theoreticalMedianSd)
    const adjustmentSigmaLps = expFlow * ratioUncertainty

    result.set(targetZone, {
      zone: targetZone,
      adjusted: true,
      factor: Number(factor.toFixed(4)),
      expectedFlowLps: Number(expFlow.toFixed(4)),
      adjustedExpectedFlowLps: Number((expFlow * factor).toFixed(4)),
      adjustmentSigmaLps: Number(adjustmentSigmaLps.toFixed(4)),
      peerZoneCount: peerRatios.length,
      peerRatioSpread: Number(scaleSpread.toFixed(4)),
      uncertaintyNote: null,
    })
  }

  return result
}

/**
 * Compute dynamic incident priority scores using:
 *   100 * (0.6 * normalised water loss + 0.4 * normalised network impact)
 * Safely handles zero denominators and missing network impact data.
 */
export function computeIncidentPriorityQueue(incidents) {
  if (!Array.isArray(incidents) || !incidents.length) return []

  const deduped = new Map()
  for (const item of incidents) {
    if (!item || !isValidZoneId(item.zone)) continue
    const key = `${item.run || 'unknown'}:${item.zone}`
    deduped.set(key, item)
  }

  const list = [...deduped.values()]
  const maxLoss = Math.max(0, ...list.map(item => (isValidNumber(item.lossLitres) ? item.lossLitres : 0)))
  const validImpacts = list.map(item => item.affectedNodes).filter(isValidNumber)
  const maxImpact = validImpacts.length ? Math.max(0, ...validImpacts) : 0

  return list
    .map(item => {
      const loss = isValidNumber(item.lossLitres) ? item.lossLitres : 0
      const hasImpact = isValidNumber(item.affectedNodes) && maxImpact > 0
      const normLoss = maxLoss > 0 ? loss / maxLoss : 0
      const normImpact = hasImpact ? item.affectedNodes / maxImpact : 0
      const priority = Number((100 * (0.6 * normLoss + 0.4 * normImpact)).toFixed(1))

      return {
        ...item,
        lossLitres: Number(loss.toFixed(1)),
        affectedNodes: isValidNumber(item.affectedNodes) ? item.affectedNodes : null,
        priority,
        impactAvailable: hasImpact,
      }
    })
    .sort((a, b) => b.priority - a.priority || b.lossLitres - a.lossLitres)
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
 * Run end-to-end analytics on a telemetry run against a healthy baseline and
 * validated Bengaluru reference datasets.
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
  const calibration = calibrateThresholds(reference, cfg, healthyResiduals, {
    isCitywide,
    digitalTwin,
  })

  const refByStep = new Map()
  if (Array.isArray(reference)) {
    for (const row of reference) {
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
      statisticalEvidence: null,
      latestResiduals: null,
      persistence: { anomalousInWindow: 0, windowSize: 0, required: cfg.persistenceRequired },
      missingChannels: [],
      missingIntervalCount: 0,
      duplicateCount,
      invalidCount,
      localisationStatus: 'unavailable',
      historicalComparison: null,
      incidents: [],
      stepDiagnostics: [],
    }
  }

  const orderedRef = [...refByStep.values()].sort((a, b) => a.step - b.step)
  const stepDiagnostics = []
  let missingIntervalCount = 0
  const zoneCusumStates = new Map()
  const baseFlowSigma =
    calibration.robustSigmaFlowLps ??
    (isCitywide ? cfg.fallbackFlowNoiseSdLps : calibration.flowThresholdLps / cfg.flowSigmaMultiplier)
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
        } else {
          rawSensorResiduals[flowChannelId] = null
          sensorResiduals[flowChannelId] = null
        }

        // Advance per-zone one-sided upper CUSUM
        const prevCusum = zoneCusumStates.get(z) ?? createZoneCusumState(z, calibration.source)
        const nextCusum = advanceZoneCusum(prevCusum, {
          step: sample.step,
          residualLps: adjRQ,
          mu0: zoneFlowMu,
          sigma0: zoneFlowSigma,
          calibrationSource: calibration.source,
          config: cfg,
        })
        zoneCusumStates.set(z, nextCusum)

        // Per-zone pressure deficits and channel availability
        const pList = zonePressureSensors.get(z) ?? []
        let zoneMaxDeficit = null
        let zoneWorstChannel = flowChannelId
        let zoneValidP = 0
        const zoneMissingP = []
        for (const p of pList) {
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
        const zoneCusumAlarm = nextCusum.thresholdCrossing
        const zoneSustainedCusum = nextCusum.sustainedCrossing

        zoneStats[z] = {
          zone: z,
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
          isAnomalous: zoneFlowExceeded || zonePressureExceeded || zoneCusumAlarm,
          // Confirmed localized candidate requires persistence / sustained drift (never 1-step extreme spike)
          isLocalizedCandidate:
            zoneSustainedCusum ||
            (zonePressureExceeded && nextCusum.consecutiveValidSteps >= cfg.cusumMinConsecutiveSteps) ||
            (zoneFlowExceeded && !zonePressurePresentAll && nextCusum.consecutiveValidSteps >= cfg.cusumMinConsecutiveSteps),
        }
      }

      const zoneList = Object.values(zoneStats)
      const rankedZones = [...zoneList]
        .map(zs => ({
          zone: zs.zone,
          channel: zs.worstPressureChannel,
          deficit: zs.maxDeficitM ?? 0,
          hasPressure: zs.maxDeficitM !== null,
          flowResidualLps: zs.flowResidualLps,
          cusum: zs.cusum,
          standardizedFlowResidual: zs.standardizedFlowResidual,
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

      // Simultaneous global pulse check only across functioning zones (never flipped by 1 unrelated offline sensor)
      const healthyActivePressureZones = zoneList.filter(zs => zs.allZonePressurePresent && zs.maxDeficitM !== null)
      const activePressuresExceeding = healthyActivePressureZones.filter(zs => zs.pressureExceeded).length
      const isUniformPulse =
        healthyActivePressureZones.length >= 2 &&
        activePressuresExceeding === healthyActivePressureZones.length &&
        spreadM !== null &&
        spreadM <= cfg.uniformSpreadThresholdM &&
        maxDeficitM < 2 * calibration.pressureThresholdM &&
        sustainedCusumZones.length === 0

      const isAnomalous = flowExceeded || pressureExceeded || cusumAlarmZones.length > 0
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
        topZoneAdjustedExpectedFlowLps: topZone?.adjustedExpectedFlowLps ?? null,
        topZoneObservedFlowLps: topZone?.observedFlowLps ?? null,
        topZoneExpectedFlowLps: topZone?.expectedFlowLps ?? null,
        topZoneCusum: topZone?.cusum ?? 0,
        topZoneStandardizedResidual: topZone?.standardizedFlowResidual ?? null,
        topZoneFlowThresholdLps: topZone?.flowThresholdLps ?? calibration.flowThresholdLps,
        topZoneSigmaFlowLps: topZone?.sigmaFlowLps ?? baseFlowSigma,
        cusumAlarmZones,
        sustainedCusumZones,
        zoneStats,
        sensorResiduals,
        rawSensorResiduals,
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

    // Legacy 4-channel telemetry path (Q0, P1, P2, P3) preserved with added CUSUM diagnostics
    const obsFlow = sample.flow_lps
    const expFlow = baseline?.flow_lps ?? null
    const flowResidualLps =
      baseline && isValidNumber(obsFlow) && isValidNumber(expFlow)
        ? Number((obsFlow - expFlow).toFixed(4))
        : null

    const prevLegacyCusum = zoneCusumStates.get('Q0') ?? createZoneCusumState('Q0', calibration.source)
    const nextLegacyCusum = advanceZoneCusum(prevLegacyCusum, {
      step: sample.step,
      residualLps: flowResidualLps,
      mu0: mu0Flow,
      sigma0: baseFlowSigma,
      calibrationSource: calibration.source,
      config: cfg,
    })
    zoneCusumStates.set('Q0', nextLegacyCusum)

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

    const isAnomalous = flowExceeded || pressureExceeded || nextLegacyCusum.thresholdCrossing
    const isLocalizedLeakCandidate =
      (flowExceeded || pressureExceeded || nextLegacyCusum.sustainedCrossing) &&
      !isUniformPulse &&
      (pressureExceeded || nextLegacyCusum.sustainedCrossing || (flowExceeded && !allChannelsPresent))

    stepDiagnostics.push({
      step: sample.step,
      baselineAvailable: Boolean(baseline),
      observedFlowLps: obsFlow,
      expectedFlowLps: expFlow,
      adjustedExpectedFlowLps: expFlow,
      flowResidualLps,
      topZoneFlowResidualLps: flowResidualLps,
      topZoneId: rankedZones[0]?.zone ?? null,
      topZoneAdjustedExpectedFlowLps: expFlow,
      topZoneObservedFlowLps: obsFlow,
      topZoneExpectedFlowLps: expFlow,
      topZoneCusum: nextLegacyCusum.cusum,
      topZoneStandardizedResidual: nextLegacyCusum.standardizedResidual,
      topZoneFlowThresholdLps: calibration.flowThresholdLps,
      topZoneSigmaFlowLps: Number(baseFlowSigma.toFixed(4)),
      cusumAlarmZones: nextLegacyCusum.thresholdCrossing ? ['Q0'] : [],
      sustainedCusumZones: nextLegacyCusum.sustainedCrossing ? ['Q0'] : [],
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
      statisticalEvidence: null,
      latestResiduals: stepDiagnostics.at(-1) ?? null,
      persistence: { anomalousInWindow: 0, windowSize: 0, required: cfg.persistenceRequired },
      missingChannels: stepDiagnostics.at(-1)?.missingChannels ?? [],
      missingIntervalCount,
      duplicateCount,
      invalidCount,
      localisationStatus: 'unavailable',
      historicalComparison: null,
      incidents: [],
      stepDiagnostics,
    }
  }

  // Mark suspected leakage steps using causal sliding persistence across valid steps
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

  const latest = validDiagnostics.at(-1)
  const latestWindow = validDiagnostics.slice(-cfg.persistenceWindow)
  const anomalousInWindow = latestWindow.filter(d => d.isAnomalous).length
  const localizedInWindow = latestWindow.filter(d => d.isLocalizedLeakCandidate).length
  const uniformInWindow = latestWindow.filter(d => d.isAnomalous && d.isUniformPulse).length
  const latestHasSustainedCusum = (latest.sustainedCusumZones?.length ?? 0) > 0

  let status = 'Normal'
  let reason = 'Flow and pressure residuals remain within calibrated healthy bounds.'

  if (localizedInWindow >= cfg.persistenceRequired || (latestHasSustainedCusum && latest.isLocalizedLeakCandidate)) {
    status = 'Suspected leak'
    const displayRes = latest.zoneStats ? (latest.topZoneFlowResidualLps ?? latest.flowResidualLps ?? 0) : (latest.flowResidualLps ?? 0)
    reason =
      `Persistent flow excess (${displayRes >= 0 ? '+' : ''}${displayRes.toFixed(2)} L/s` +
      (latest.cusumTriggered ? `, CUSUM=${latest.topZoneCusum.toFixed(2)}>${cfg.cusumH}` : '') +
      `) across ${Math.max(localizedInWindow, 1)} of ${latestWindow.length} recent steps.`
  } else if (
    (latest.isAnomalous && uniformInWindow >= cfg.persistenceRequired) ||
    (latest.isAnomalous && anomalousInWindow >= 1) ||
    (latest.cusumTriggered && !latest.isLocalizedLeakCandidate)
  ) {
    status = 'Review needed'
    if (uniformInWindow >= cfg.persistenceRequired || latest.isUniformPulse) {
      reason =
        'Excess flow with near-uniform pressure drops across branches may indicate a tank refill or normal demand pulse.'
    } else if (latest.cusumTriggered && latest.topZoneStandardizedResidual !== null && latest.topZoneStandardizedResidual <= cfg.cusumK) {
      reason =
        `Elevated CUSUM (${latest.topZoneCusum.toFixed(2)}) recovering after earlier pulse; residual settled (${latest.topZoneStandardizedResidual.toFixed(2)} σ).`
    } else {
      reason =
        `Transient deviation (${anomalousInWindow} of ${latestWindow.length} steps; CUSUM ${latest.topZoneCusum.toFixed(2)}); awaiting sustained evidence.`
    }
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

  // Localisation: prefer Neha's WNTR pressure_signatures.csv when available, else provisional ranking
  let zone = null
  let alternative = null
  let confidence = null
  let localisationStatus = 'unavailable'
  let marginM = null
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
      (latest.flowExceeded && missingChannels.length > 0))

  if (
    (status === 'Suspected leak' || (status === 'Review needed' && hasLocalizedSignal)) &&
    hasActiveStepResidual &&
    digitalTwin?.signaturesByStep
  ) {
    const sigMatch = matchPressureSignature({
      step: latest.step,
      observedResiduals: latest.sensorResiduals ?? null,
      sensorCatalog,
      flowResidualLps: latest.flowResidualLps,
      pressureDeficitsM: latest.pressureDeficitsM,
      signaturesByStep: digitalTwin.signaturesByStep,
    })
    if (sigMatch?.best) {
      zone = sigMatch.best.zone
      alternative = sigMatch.alternate?.zone ?? null
      candidateId = sigMatch.best.candidateId
      candidateNode = sigMatch.best.nodeId
      signatureRmse = Number(sigMatch.best.normalizedRmse.toFixed(3))
      marginM = sigMatch.margin
      localisationStatus = 'signature_matched'
      if (status === 'Suspected leak') {
        confidence = Math.min(
          98,
          Math.max(35, Math.round(55 + (sigMatch.margin ?? 0) * 4 - (missingChannels.length ? 15 : 0)))
        )
      }
    }
  }

  if (!zone) {
    if (status === 'Suspected leak' && latest.rankedZones.length >= 1) {
      zone = latest.rankedZones[0].zone
      alternative = latest.rankedZones[1]?.zone ?? null
      marginM = latest.spreadM
      localisationStatus = 'provisional'
      if (latest.rankedZones.length >= 2 && !missingChannels.length) {
        confidence = Math.min(95, Math.max(40, Math.round(50 + (marginM ?? 0) * 12)))
      } else {
        confidence = Math.min(70, Math.max(30, Math.round(40 + (marginM ?? 0) * 8)))
      }
    } else if (status === 'Review needed' && hasLocalizedSignal && latest.rankedZones.length >= 1) {
      zone = latest.rankedZones[0].zone
      alternative = latest.rankedZones[1]?.zone ?? null
      marginM = latest.spreadM
      localisationStatus = 'provisional'
    }
  }

  // Water loss estimation: sum positive excess flow * interval duration strictly over suspected leakage intervals
  // For multi-zone runs, integrate excess flow on the isolated target zone rather than all 9 noisy inlets
  const suspectedSteps = validDiagnostics.filter(d => suspectedStepSet.has(d.step))
  let lossLitres = null
  let meanSuspectedExcessLps = null
  if (suspectedSteps.length > 0 && status === 'Suspected leak') {
    const positiveExcesses = suspectedSteps.map(d => {
      if (d.zoneStats && zone && d.zoneStats[zone]) {
        const zRes = d.zoneStats[zone].flowResidualLps
        return zRes !== null && zRes > 0 ? zRes : 0
      }
      return d.flowResidualLps > 0 ? d.flowResidualLps : 0
    })
    const totalExcessLpsSteps = positiveExcesses.reduce((acc, v) => acc + v, 0)
    lossLitres = Number((totalExcessLpsSteps * stepSeconds).toFixed(1))
    meanSuspectedExcessLps = totalExcessLpsSteps / suspectedSteps.length
  }

  const financial = lossLitres !== null ? estimateFinancialImpactInr(lossLitres, refData) : null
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

  // Hydraulic impact: use healthy_node_heads.csv & candidate_node_heads.csv when available; never invent nodes
  let affectedNodes = null
  let affectedNodeIds = []
  let impactSource = 'unavailable'
  const hasHeadTables =
    digitalTwin?.healthyNodeHeadsByStep?.size > 0 &&
    digitalTwin?.candidateNodeHeadsByCandidate?.size > 0
  if (
    status === 'Suspected leak' &&
    candidateId &&
    hasHeadTables
  ) {
    const impact = computeHydraulicImpact({
      healthyNodeHeadsByStep: digitalTwin.healthyNodeHeadsByStep,
      candidateNodeHeadsByCandidate: digitalTwin.candidateNodeHeadsByCandidate,
      candidateId,
      flaggedSteps: suspectedSteps.map(d => d.step),
      serviceThresholdM,
    })
    if (impact) {
      affectedNodes = impact.affectedNodeCount
      affectedNodeIds = impact.affectedNodeIds
      impactSource = 'wntr_node_heads'
    }
  } else if (status === 'Suspected leak' && digitalTwin) {
    impactSource = 'unavailable_citywide_node_heads'
  } else if (zone && network?.geojson?.features?.length && !digitalTwin) {
    const zoneNodeCount = network.geojson.features.filter(
      f => f?.geometry?.type === 'Point' && f?.properties?.zone === zone
    ).length
    if (zoneNodeCount > 0) {
      affectedNodes = zoneNodeCount
      impactSource = 'loaded_network_zone_nodes'
    }
  }

  const incidents =
    status === 'Suspected leak' && zone && lossLitres !== null
      ? computeIncidentPriorityQueue([
          {
            run,
            zone,
            lossLitres,
            affectedNodes,
            reason,
            step: latest.step,
          },
        ])
      : []

  const activeZoneKey = zone && latest.zoneStats?.[zone] ? zone : latest.topZoneId
  const focusZoneStat = activeZoneKey && latest.zoneStats?.[activeZoneKey] ? latest.zoneStats[activeZoneKey] : null
  const focusCusum =
    (activeZoneKey && cusumSummary[activeZoneKey]) ||
    cusumSummary.Q0 ||
    Object.values(cusumSummary).sort((a, b) => b.cusum - a.cusum)[0] ||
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
    observedFlowLps: focusZoneStat?.observedFlowLps ?? latest.observedFlowLps,
    expectedFlowLps: focusZoneStat?.expectedFlowLps ?? latest.expectedFlowLps,
    adjustedExpectedFlowLps: focusZoneStat?.adjustedExpectedFlowLps ?? latest.adjustedExpectedFlowLps,
    flowResidualLps: focusZoneStat?.flowResidualLps ?? latest.flowResidualLps,
    pressureDeficitM: focusZoneStat?.maxDeficitM ?? latest.maxDeficitM,
    adaptiveFlowThresholdLps: focusZoneStat?.flowThresholdLps ?? calibration.flowThresholdLps,
    adaptivePressureThresholdM: calibration.pressureThresholdM,
    robustSigmaFlowLps: focusZoneStat?.sigmaFlowLps ?? calibration.robustSigmaFlowLps,
    robustSigmaPressureM: calibration.robustSigmaPressureM,
    standardizedFlowResidual: focusCusum?.standardizedResidual ?? null,
    cusumValue: focusCusum?.cusum ?? 0,
    cusumPeak: focusCusum?.peakCusum ?? 0,
    cusumH: cfg.cusumH,
    cusumK: cfg.cusumK,
    cusumThresholdCrossing: Boolean(focusCusum?.thresholdCrossing),
    cusumSustainedCrossing: Boolean(focusCusum?.sustainedCrossing),
    cusumFirstAlarmStep: focusCusum?.firstAlarmStep ?? null,
    cusumConsecutiveValidSteps: focusCusum?.consecutiveValidSteps ?? 0,
    cusumAlarmZones: latest.cusumAlarmZones ?? [],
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
    lossLitres,
    financialImpactInr: financial ? Number(financial.costInr.toFixed(2)) : null,
    costPerKlInr: refData.bwssb.avgCostPerKlInr,
    financialLabel: financial?.label ?? null,
    affectedNodes,
    affectedNodeIds,
    impactSource,
    serviceThresholdM,
    priority: incidents[0]?.priority ?? null,
    reason,
    calibration,
    baselineAdjustment,
    cusum: cusumSummary,
    statisticalEvidence,
    latestResiduals: latest,
    persistence: {
      anomalousInWindow,
      localizedInWindow,
      windowSize: latestWindow.length,
      required: cfg.persistenceRequired,
      suspectedIntervalCount: suspectedSteps.length,
    },
    missingChannels,
    missingIntervalCount,
    duplicateCount,
    invalidCount,
    localisationStatus,
    localisationMarginM: marginM !== null ? Number(marginM.toFixed(2)) : null,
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

  let hits = 0
  let falseAlarms = 0
  let totalLeakRuns = 0
  let totalNonLeakRuns = 0
  let zoneCorrect = 0
  const delaysMin = []
  const volumeErrors = []

  for (const { pred, truth } of matched) {
    const isActualLeak = Boolean(
      truth.is_leak === true || truth.is_leak === 1 || String(truth.is_leak).toLowerCase() === 'true'
    )
    const predictedLeak = pred.status === 'Suspected leak'
    const truthZone = truth.true_zone || truth.zone || ''
    const truthOnset = truth.leak_start_step ?? truth.onset_step
    const truthLoss = truth.true_loss_litres ?? truth.true_litres_30min

    if (isActualLeak) {
      totalLeakRuns++
      if (predictedLeak) hits++
      if (truthZone && pred.zone === truthZone) zoneCorrect++
      if (
        pred.detect_step != null &&
        truthOnset != null &&
        Number.isFinite(Number(pred.detect_step)) &&
        Number.isFinite(Number(truthOnset))
      ) {
        delaysMin.push((Number(pred.detect_step) - Number(truthOnset)) * 5)
      }
      if (
        (pred.lossLitres ?? pred.estimated_loss_litres) != null &&
        truthLoss != null &&
        Number.isFinite(Number(pred.lossLitres ?? pred.estimated_loss_litres)) &&
        Number.isFinite(Number(truthLoss))
      ) {
        volumeErrors.push(
          Math.abs(Number(pred.lossLitres ?? pred.estimated_loss_litres) - Number(truthLoss))
        )
      }
    } else {
      totalNonLeakRuns++
      if (predictedLeak) falseAlarms++
    }
  }

  const medDelay = median(delaysMin)
  const volMae = volumeErrors.length ? mean(volumeErrors) : null

  return {
    matchedRuns: matched.length,
    totalTruthRuns: truthByRun.size,
    hits,
    totalLeakRuns,
    falseAlarms,
    totalNonLeakRuns,
    zoneCorrect,
    zoneAccuracyPct: totalLeakRuns > 0 ? Number(((zoneCorrect / totalLeakRuns) * 100).toFixed(1)) : null,
    medianDelayMin: medDelay !== null ? Number(medDelay.toFixed(1)) : null,
    volumeMaeLitres: volMae !== null ? Number(volMae.toFixed(1)) : null,
  }
}
