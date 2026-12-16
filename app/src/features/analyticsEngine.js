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
  minFlowThresholdLps: 0.5,
  minPressureThresholdM: 1.0,
  persistenceWindow: 3,
  persistenceRequired: 2,
  minCalibrationSamples: 5,
  uniformSpreadThresholdM: 0.35,
}

function isValidNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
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

function mean(values) {
  return values.length ? values.reduce((acc, v) => acc + v, 0) / values.length : 0
}

function stdDev(values) {
  if (values.length < 2) return 0
  const m = mean(values)
  const variance = values.reduce((acc, v) => acc + (v - m) ** 2, 0) / values.length
  return Math.sqrt(variance)
}

function median(values) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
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

/**
 * Calibrate flow/pressure residual thresholds from healthy baseline data when
 * sufficient healthy samples exist; otherwise fall back to prototype defaults.
 */
export function calibrateThresholds(reference, config = DEFAULT_DETECTOR_CONFIG, healthyResiduals = null) {
  const cfg = { ...DEFAULT_DETECTOR_CONFIG, ...config }

  if (Array.isArray(healthyResiduals) && healthyResiduals.length >= cfg.minCalibrationSamples) {
    const flowRes = healthyResiduals.map(r => Math.abs(r.flowResidualLps)).filter(Number.isFinite)
    const pressRes = healthyResiduals
      .flatMap(r => r.pressureDeficitsM ?? [])
      .map(Math.abs)
      .filter(Number.isFinite)
    if (flowRes.length >= cfg.minCalibrationSamples && pressRes.length >= cfg.minCalibrationSamples) {
      return {
        mode: 'calibrated_from_healthy_residuals',
        sampleCount: flowRes.length,
        flowThresholdLps: Number(Math.max(cfg.minFlowThresholdLps, mean(flowRes) + 3 * stdDev(flowRes)).toFixed(3)),
        pressureThresholdM: Number(Math.max(cfg.minPressureThresholdM, mean(pressRes) + 3 * stdDev(pressRes)).toFixed(3)),
      }
    }
  }

  return {
    mode: 'prototype_defaults',
    sampleCount: Array.isArray(healthyResiduals) ? healthyResiduals.length : 0,
    flowThresholdLps: cfg.minFlowThresholdLps,
    pressureThresholdM: cfg.minPressureThresholdM,
  }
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
  const calibration = calibrateThresholds(reference, cfg, healthyResiduals)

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

      const sensorResiduals = {}
      const missingChannels = []
      const zoneFlowMap = new Map()
      const zonePressureMap = new Map()
      let obsFlowSum = 0
      let expFlowSum = 0
      let validFlowCount = 0
      let validPressureCount = 0
      let totalPressureCount = 0

      for (const id of sensorIds) {
        const meta = parseSensorMeta(id, sensorCatalog)
        const obs = obsSensors[id] ?? null
        const exp = expSensors?.[id] ?? null
        if (obs === null) missingChannels.push(id)

        if (meta.kind === 'flow') {
          if (baseline && isValidNumber(obs) && isValidNumber(exp)) {
            const diff = Number((obs - exp).toFixed(4))
            sensorResiduals[id] = diff
            obsFlowSum += obs
            expFlowSum += exp
            validFlowCount++
            if (meta.zone) zoneFlowMap.set(meta.zone, (zoneFlowMap.get(meta.zone) ?? 0) + diff)
          } else {
            sensorResiduals[id] = null
          }
        } else {
          totalPressureCount++
          if (baseline && isValidNumber(obs) && isValidNumber(exp)) {
            const deficit = Number((exp - obs).toFixed(4))
            sensorResiduals[id] = deficit
            validPressureCount++
            if (meta.zone) {
              const prev = zonePressureMap.get(meta.zone)
              if (!prev || deficit > prev.deficit) {
                zonePressureMap.set(meta.zone, { zone: meta.zone, channel: id, deficit })
              }
            }
          } else {
            sensorResiduals[id] = null
          }
        }
      }

      const flowResidualLps = validFlowCount > 0 ? Number((obsFlowSum - expFlowSum).toFixed(4)) : null
      const maxZoneFlowResidual = zoneFlowMap.size ? Math.max(...zoneFlowMap.values()) : null
      const zoneSet = new Set([...zonePressureMap.keys(), ...zoneFlowMap.keys()])
      const rankedZones = [...zoneSet]
        .map(zone => {
          const p = zonePressureMap.get(zone)
          const zFlow = zoneFlowMap.get(zone) ?? null
          return {
            zone,
            channel: p?.channel ?? (sensorIds.find(id => parseSensorMeta(id, sensorCatalog).zone === zone) || zone),
            deficit: p?.deficit ?? 0,
            hasPressure: Boolean(p),
            flowResidualLps: zFlow !== null ? Number(zFlow.toFixed(4)) : null,
          }
        })
        .sort((a, b) => (b.deficit - a.deficit) || ((b.flowResidualLps ?? 0) - (a.flowResidualLps ?? 0)))

      const pressureZones = rankedZones.filter(z => z.hasPressure).sort((a, b) => b.deficit - a.deficit)
      const maxDeficitM = pressureZones.length ? pressureZones[0].deficit : null
      const spreadM = pressureZones.length >= 2 ? pressureZones[0].deficit - pressureZones[1].deficit : null
      const allChannelsPresent = validPressureCount === totalPressureCount && totalPressureCount > 0

      const flowExceeded =
        (flowResidualLps !== null && flowResidualLps >= calibration.flowThresholdLps) ||
        (maxZoneFlowResidual !== null && maxZoneFlowResidual >= calibration.flowThresholdLps)
      const pressureExceeded = maxDeficitM !== null && maxDeficitM >= calibration.pressureThresholdM
      const isUniformPulse =
        allChannelsPresent &&
        pressureZones.length >= 2 &&
        spreadM <= cfg.uniformSpreadThresholdM &&
        pressureZones[0].deficit < 2 * calibration.pressureThresholdM

      const isAnomalous = flowExceeded || pressureExceeded
      const isLocalizedLeakCandidate =
        isAnomalous &&
        !isUniformPulse &&
        (pressureExceeded || (flowExceeded && !allChannelsPresent))

      stepDiagnostics.push({
        step: sample.step,
        baselineAvailable: Boolean(baseline),
        observedFlowLps: validFlowCount > 0 ? Number(obsFlowSum.toFixed(4)) : null,
        expectedFlowLps: validFlowCount > 0 ? Number(expFlowSum.toFixed(4)) : null,
        flowResidualLps,
        sensorResiduals,
        pressureDeficitsM: pressureZones.map(z => z.deficit),
        rankedZones,
        maxDeficitM,
        spreadM,
        flowExceeded,
        pressureExceeded,
        isUniformPulse,
        isAnomalous,
        isLocalizedLeakCandidate,
        missingChannels,
      })
      continue
    }

    const flowResidualLps =
      baseline && isValidNumber(sample.flow_lps) && isValidNumber(baseline.flow_lps)
        ? Number((sample.flow_lps - baseline.flow_lps).toFixed(4))
        : null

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

    const isAnomalous = flowExceeded || pressureExceeded
    const isLocalizedLeakCandidate =
      isAnomalous &&
      !isUniformPulse &&
      (pressureExceeded || (flowExceeded && !allChannelsPresent))

    stepDiagnostics.push({
      step: sample.step,
      baselineAvailable: Boolean(baseline),
      observedFlowLps: sample.flow_lps,
      expectedFlowLps: baseline?.flow_lps ?? null,
      flowResidualLps,
      pressureDeficitsM,
      rankedZones,
      maxDeficitM,
      spreadM,
      flowExceeded,
      pressureExceeded,
      isUniformPulse,
      isAnomalous,
      isLocalizedLeakCandidate,
      missingChannels: [
        ...(sample.flow_lps === null ? ['Q0'] : []),
        ...[0, 1, 2].filter(idx => sample.head_m[idx] === null).map(idx => CHANNELS[idx + 1]),
      ],
    })
  }

  const validDiagnostics = stepDiagnostics.filter(d => d.baselineAvailable && d.flowResidualLps !== null)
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
    if (localizedHits.length >= cfg.persistenceRequired) {
      for (const hit of localizedHits) {
        suspectedStepSet.add(hit.step)
      }
    }
  }

  const latest = validDiagnostics.at(-1)
  const latestWindow = validDiagnostics.slice(-cfg.persistenceWindow)
  const anomalousInWindow = latestWindow.filter(d => d.isAnomalous).length
  const localizedInWindow = latestWindow.filter(d => d.isLocalizedLeakCandidate).length
  const uniformInWindow = latestWindow.filter(d => d.isAnomalous && d.isUniformPulse).length

  let status = 'Normal'
  let reason = 'Flow and pressure residuals remain within calibrated healthy bounds.'

  if (localizedInWindow >= cfg.persistenceRequired) {
    status = 'Suspected leak'
    const flowNote = latest.flowResidualLps == null ? 'Inlet flow unavailable'
      : 'Inlet flow difference ' + (latest.flowResidualLps > 0 ? '+' : '') + latest.flowResidualLps.toFixed(2) + ' L/s'
    reason = `Localized anomalies across ${localizedInWindow} of ${latestWindow.length} recent steps. ${flowNote}.`
  } else if (
    (latest.isAnomalous && uniformInWindow >= cfg.persistenceRequired) ||
    (latest.isAnomalous && anomalousInWindow >= 1)
  ) {
    status = 'Review needed'
    if (uniformInWindow >= cfg.persistenceRequired || latest.isUniformPulse) {
      reason =
        'Excess flow with near-uniform pressure drops across branches may indicate a tank refill or normal demand pulse.'
    } else {
      reason =
        `Transient deviation (${anomalousInWindow} of ${latestWindow.length} steps); awaiting persistence.`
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

  // Water loss estimation: sum positive excess flow * interval duration strictly over suspected leakage intervals
  const suspectedSteps = validDiagnostics.filter(d => suspectedStepSet.has(d.step))
  let lossLitres = null
  let meanSuspectedExcessLps = null
  if (suspectedSteps.length > 0 && status === 'Suspected leak') {
    const positiveExcesses = suspectedSteps
      .map(d => (d.flowResidualLps > 0 ? d.flowResidualLps : 0))
    const totalExcessLpsSteps = positiveExcesses.reduce((acc, v) => acc + v, 0)
    lossLitres = Number((totalExcessLpsSteps * stepSeconds).toFixed(1))
    meanSuspectedExcessLps = totalExcessLpsSteps / suspectedSteps.length
  }

  const financial = lossLitres !== null ? estimateFinancialImpactInr(lossLitres, refData) : null
  const excessForComparison =
    meanSuspectedExcessLps ?? (status !== 'Normal' && latest.flowResidualLps > 0 ? latest.flowResidualLps : null)
  const historicalComparison =
    status !== 'Normal' && excessForComparison !== null
      ? compareToHistoricalLeakage(excessForComparison, refData)
      : null

  // Localisation: prefer Neha's WNTR pressure_signatures.csv when available, else provisional pressure deficit
  let zone = null
  let alternative = null
  let confidence = null
  let localisationStatus = 'unavailable'
  let marginM = null
  let candidateId = null
  let candidateNode = null
  let signatureRmse = null

  const hasLocalizedSignal =
    latest.rankedZones.length >= 1 &&
    !latest.isUniformPulse &&
    ((latest.maxDeficitM ?? 0) >= calibration.pressureThresholdM || (latest.flowExceeded && missingChannels.length > 0))

  if ((status === 'Suspected leak' || (status === 'Review needed' && hasLocalizedSignal)) && digitalTwin?.signaturesByStep) {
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
