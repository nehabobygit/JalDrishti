import { parseNetworkFiles } from './network/adapter.js'

function csvCells(line) {
  const cells = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"' && line[i + 1] === '"' && quoted) {
      cell += '"'
      i++
    } else if (ch === '"') {
      quoted = !quoted
    } else if (ch === ',' && !quoted) {
      cells.push(cell.trim())
      cell = ''
    } else {
      cell += ch
    }
  }
  cells.push(cell.trim())
  return cells
}

export function parseCsvTable(text) {
  if (typeof text !== 'string') return []
  const lines = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/).filter(Boolean)
  if (lines.length < 2) return []
  const headers = csvCells(lines[0])
  return lines.slice(1).map(line => {
    const values = csvCells(line)
    return Object.fromEntries(headers.map((header, idx) => [header, values[idx] ?? '']))
  })
}

function groupRuns(rows) {
  const byRun = new Map()
  for (const row of rows || []) {
    if (!row || typeof row.run !== 'string' || !Number.isSafeInteger(row.step)) continue
    if (!byRun.has(row.run)) byRun.set(row.run, [])
    if (row.sensors && typeof row.sensors === 'object' && !Array.isArray(row.sensors)) {
      byRun.get(row.run).push({
        run: row.run,
        step: row.step,
        sensors: { ...row.sensors },
      })
    } else {
      byRun.get(row.run).push({
        run: row.run,
        step: row.step,
        flow_lps: row.flow_lps ?? null,
        head_m: Array.isArray(row.head_m) ? [...row.head_m] : [null, null, null],
      })
    }
  }
  for (const list of byRun.values()) {
    list.sort((a, b) => a.step - b.step)
  }
  return byRun
}

const SIGNATURE_META_COLUMNS = new Set([
  'candidate_id',
  'zone',
  'node_id',
  'profile',
  'severity',
  'step',
  'leak_lps',
  'leak_area_m2',
  'leak_basis',
  'nominal_leak_lps',
  'delta_flow_lps',
  'delta_p1_m',
  'delta_p2_m',
  'delta_p3_m',
])

/**
 * Build a unified, validated Digital Twin context from Member 2's output bundle
 * without modifying or duplicating source simulation files.
 */
export function buildDigitalTwinContext({
  manifest,
  validation = null,
  modelAssumptions = null,
  geography,
  boundaryGeojson = null,
  networkGeojson,
  roadCorridorsGeojson = null,
  landmarksGeojson = null,
  nodesCsv,
  pipesCsv,
  sensorsCsv,
  sensorCoverageCsv = null,
  healthyBaseline,
  normalBaseline,
  exampleRuns,
  exampleScenariosCsv,
  blindRuns,
  pressureSignaturesCsv,
  leakSensorSensitivityCsv = null,
  healthyNodeHeadsCsv = null,
  candidateNodeHeadsCsv = null,
  demandAllocationCsv,
}) {
  if (!manifest?.bundle) {
    throw new Error('Digital twin manifest is missing bundle metadata.')
  }

  const parsedNetwork = parseNetworkFiles({
    nodesText: nodesCsv,
    pipesText: pipesCsv,
    sensorsText: sensorsCsv,
  })

  const zonesMap = {}
  const rawZones = manifest.zones || geography?.zones || {}
  for (const [zoneId, info] of Object.entries(rawZones)) {
    zonesMap[zoneId] = {
      id: zoneId,
      name: info?.name || zoneId,
      anchor: info?.anchor || info?.anchor_lon_lat || null,
      flowSensor: info?.flow_sensor || null,
      pressureSensors: Array.isArray(info?.pressure_sensors) ? info.pressure_sensors : [],
    }
  }
  if (!Object.keys(zonesMap).length) {
    for (const s of parsedNetwork.sensors) {
      if (s.zone && !zonesMap[s.zone]) {
        zonesMap[s.zone] = { id: s.zone, name: s.zone, anchor: null, flowSensor: null, pressureSensors: [] }
      }
    }
  }

  // Prefer the validated Digital Twin network.geojson for map rendering
  const network = {
    ...parsedNetwork,
    geojson: networkGeojson?.type === 'FeatureCollection' ? networkGeojson : parsedNetwork.geojson,
    boundaryGeojson: boundaryGeojson?.type === 'Feature' || boundaryGeojson?.type === 'FeatureCollection' ? boundaryGeojson : null,
    roadCorridorsGeojson: roadCorridorsGeojson?.type === 'FeatureCollection' ? roadCorridorsGeojson : null,
    zones: Object.values(zonesMap),
    simulated: Boolean(manifest.simulated),
    bundle: manifest.bundle,
    scope: manifest.scope || null,
  }

  const landmarks = (landmarksGeojson?.features ?? [])
    .filter(f => f?.geometry?.type === 'Point' && Array.isArray(f.geometry.coordinates))
    .map(f => [f.properties?.name || '', f.geometry.coordinates[0], f.geometry.coordinates[1]])
  if (!landmarks.length) {
    for (const zone of Object.values(zonesMap)) {
      if (Array.isArray(zone.anchor) && zone.anchor.length >= 2) {
        landmarks.push([`${zone.id} · ${zone.name}`, zone.anchor[0], zone.anchor[1]])
      }
    }
  }

  const scenarioMeta = new Map()
  for (const row of parseCsvTable(exampleScenariosCsv)) {
    if (row.run) {
      scenarioMeta.set(row.run, {
        run: row.run,
        targetZone: row.target_zone || null,
        scenario: row.scenario,
        offlineSensor: row.offline_sensor || null,
        leakBasis: row.leak_basis || (row.leak_profile ? 'case_study_physical_prior' : 'none'),
        leakProfile: row.leak_profile || null,
        nominalLeakLps: row.nominal_leak_lps ? Number(row.nominal_leak_lps) : null,
      })
    }
  }

  const exampleRunsById = groupRuns(exampleRuns)
  const blindRunsById = groupRuns(blindRuns)

  const signaturesByStep = new Map()
  for (const row of parseCsvTable(pressureSignaturesCsv)) {
    const step = Number(row.step)
    if (!Number.isSafeInteger(step)) continue
    const residuals = {}
    for (const [col, val] of Object.entries(row)) {
      if (SIGNATURE_META_COLUMNS.has(col) || val === '') continue
      const num = Number(val)
      if (Number.isFinite(num)) residuals[col] = num
    }
    const hasLegacyDelta =
      row.delta_flow_lps !== undefined ||
      row.delta_p1_m !== undefined
    if (!signaturesByStep.has(step)) signaturesByStep.set(step, [])
    signaturesByStep.get(step).push({
      candidateId: row.candidate_id,
      zone: row.zone,
      nodeId: row.node_id,
      profile: row.profile || null,
      leakAreaM2: row.leak_area_m2 ? Number(row.leak_area_m2) : null,
      step,
      leakLps: row.leak_lps ? Number(row.leak_lps) : null,
      residuals,
      ...(hasLegacyDelta
        ? {
            deltaFlowLps: Number(row.delta_flow_lps),
            deltaP: [Number(row.delta_p1_m), Number(row.delta_p2_m), Number(row.delta_p3_m)],
          }
        : {}),
      leakBasis: row.leak_basis || (row.profile ? 'case_study_physical_prior' : null),
      severity: row.severity,
      nominalLeakLps: row.nominal_leak_lps ? Number(row.nominal_leak_lps) : null,
    })
  }

  const headTableStats = {
    healthyRowCount: 0,
    candidateRowCount: 0,
    duplicateKeyCount: 0,
    invalidRowCount: 0,
    healthyNodeIds: new Set(),
    candidateIds: new Set(),
  }

  const healthyNodeHeadsByStep = new Map()
  if (healthyNodeHeadsCsv) {
    for (const row of parseCsvTable(healthyNodeHeadsCsv)) {
      const step = Number(row.step)
      const head = Number(row.pressure_head_m)
      if (!Number.isSafeInteger(step) || step < 0 || !row.node_id || !Number.isFinite(head)) {
        headTableStats.invalidRowCount++
        continue
      }
      if (!healthyNodeHeadsByStep.has(step)) healthyNodeHeadsByStep.set(step, new Map())
      const stepMap = healthyNodeHeadsByStep.get(step)
      if (stepMap.has(row.node_id)) {
        headTableStats.duplicateKeyCount++
        continue
      }
      stepMap.set(row.node_id, head)
      headTableStats.healthyRowCount++
      headTableStats.healthyNodeIds.add(row.node_id)
    }
  }

  const candidateNodeHeadsByCandidate = new Map()
  if (candidateNodeHeadsCsv) {
    for (const row of parseCsvTable(candidateNodeHeadsCsv)) {
      const step = Number(row.step)
      const head = Number(row.pressure_head_m)
      if (!row.candidate_id || !Number.isSafeInteger(step) || step < 0 || !row.node_id || !Number.isFinite(head)) {
        headTableStats.invalidRowCount++
        continue
      }
      if (!candidateNodeHeadsByCandidate.has(row.candidate_id)) {
        candidateNodeHeadsByCandidate.set(row.candidate_id, new Map())
      }
      const byStep = candidateNodeHeadsByCandidate.get(row.candidate_id)
      if (!byStep.has(step)) byStep.set(step, new Map())
      const stepMap = byStep.get(step)
      if (stepMap.has(row.node_id)) {
        headTableStats.duplicateKeyCount++
        continue
      }
      stepMap.set(row.node_id, head)
      headTableStats.candidateRowCount++
      headTableStats.candidateIds.add(row.candidate_id)
    }
  }

  const sensorCoverage = sensorCoverageCsv
    ? parseCsvTable(sensorCoverageCsv).map(row => ({
        zone: row.zone,
        nodeId: row.node_id,
        pressureMeterAtNode: String(row.pressure_meter_at_node).toLowerCase() === 'true',
        networkDistanceM: Number(row.network_distance_to_zone_gauge_m),
        distanceFlag: String(row.distance_flag).toLowerCase() === 'true',
      }))
    : []

  const leakSensorSensitivity = leakSensorSensitivityCsv
    ? parseCsvTable(leakSensorSensitivityCsv).map(row => ({
        candidateId: row.candidate_id,
        zone: row.zone,
        nodeId: row.node_id,
        profile: row.profile,
        zonePeakSensorSd: Number(row.zone_peak_sensor_sd),
        cityPeakSensorSd: Number(row.city_peak_sensor_sd),
        belowCity3sdHeuristic: String(row.below_city_3sd_heuristic).toLowerCase() === 'true',
      }))
    : []

  const demandAllocation = parseCsvTable(demandAllocationCsv).map(row => ({
    zone: row.zone || null,
    nodeId: row.node_id,
    domesticLps: Number(row.domestic_lps),
    nonDomesticLps: Number(row.non_domestic_lps),
    industrialLps: Number(row.industrial_lps),
    totalLps: Number(row.total_lps),
  }))

  return {
    bundle: manifest.bundle,
    manifest,
    validation,
    modelAssumptions,
    geography,
    zones: zonesMap,
    network,
    landmarks,
    healthyBaseline: Array.isArray(healthyBaseline) ? healthyBaseline : [],
    normalBaseline: Array.isArray(normalBaseline) ? normalBaseline : [],
    exampleRunsById,
    blindRunsById,
    scenarioMeta,
    signaturesByStep,
    healthyNodeHeadsByStep,
    candidateNodeHeadsByCandidate,
    headTableStats: {
      healthyRowCount: headTableStats.healthyRowCount,
      candidateRowCount: headTableStats.candidateRowCount,
      healthyNodeCount: headTableStats.healthyNodeIds.size,
      candidateCount: headTableStats.candidateIds.size,
      duplicateKeyCount: headTableStats.duplicateKeyCount,
      invalidRowCount: headTableStats.invalidRowCount,
      stepsCount: healthyNodeHeadsByStep.size,
    },
    sensorCoverage,
    leakSensorSensitivity,
    demandAllocation,
  }
}

const DEFAULT_FLOW_NOISE_SD_LPS = 0.06
const DEFAULT_PRESSURE_NOISE_SD_M = 0.08
const MIN_UNCERTAINTY = 1e-6

function isFlowSensorId(sensorId, sensorCatalog) {
  return sensorCatalog?.get?.(sensorId)?.kind === 'flow' || sensorId === 'Q0' || sensorId.endsWith('-Q0')
}

function sensorZoneFromId(sensorId, sensorCatalog) {
  if (sensorCatalog?.get?.(sensorId)?.zone) return sensorCatalog.get(sensorId).zone
  const parts = String(sensorId).split('-')
  return parts.length >= 3 ? parts.slice(1, -1).join('-') : null
}

function combineModalDistances(dFlow, dPressure) {
  if (dFlow !== null && dPressure !== null) {
    return Math.sqrt(0.5 * (dFlow ** 2 + dPressure ** 2))
  }
  return dFlow ?? dPressure ?? Number.POSITIVE_INFINITY
}

function buildLocalisationOutcome({
  rankedCandidates,
  bestZonePressureCount,
  healthyMetrics,
  usableChannels,
  missingObservedChannels,
  stepsUsed,
  zoneAmbiguityRelativeMargin,
  zoneAmbiguityAbsoluteMargin,
  junctionAmbiguityRelativeMargin,
  junctionAmbiguityAbsoluteMargin,
}) {
  if (!rankedCandidates.length) return null

  const rankedZonesMap = new Map()
  for (const cand of rankedCandidates) {
    if (!rankedZonesMap.has(cand.zone)) {
      rankedZonesMap.set(cand.zone, { zone: cand.zone, bestCandidate: cand, candidates: [] })
    }
    rankedZonesMap.get(cand.zone).candidates.push(cand)
  }
  const zoneRankings = [...rankedZonesMap.values()].sort(
    (a, b) => a.bestCandidate.distance - b.bestCandidate.distance
  )

  const bestZoneEntry = zoneRankings[0]
  const secondZoneEntry = zoneRankings[1] ?? null
  const best = bestZoneEntry.bestCandidate
  const alternate = secondZoneEntry?.bestCandidate ?? null

  const absoluteMargin = alternate ? Number((alternate.distance - best.distance).toFixed(4)) : null
  const relativeMargin = alternate
    ? Number(((alternate.distance - best.distance) / Math.max(alternate.distance, 1e-9)).toFixed(4))
    : null

  const secondNodeInZone = bestZoneEntry.candidates.find(c => c.nodeId !== best.nodeId) ?? null
  const junctionMargin = secondNodeInZone
    ? Number((secondNodeInZone.distance - best.distance).toFixed(4))
    : null
  const junctionRelativeMargin = secondNodeInZone
    ? Number(((secondNodeInZone.distance - best.distance) / Math.max(secondNodeInZone.distance, 1e-9)).toFixed(4))
    : null

  const flowChannelCount = usableChannels.filter(ch => ch.kind === 'flow').length
  const pressureChannelCount = usableChannels.filter(ch => ch.kind === 'pressure').length
  const uniqueChannelIds = usableChannels.map(ch => ch.id)

  const junctionAmbiguous = Boolean(
    secondNodeInZone &&
      (bestZonePressureCount === 0 ||
        junctionMargin < junctionAmbiguityAbsoluteMargin ||
        (secondNodeInZone.distance > 0.25 && junctionRelativeMargin < junctionAmbiguityRelativeMargin))
  )

  const healthyDistance = healthyMetrics.distance
  const betterThanHealthy = best.distance < healthyDistance
  const insufficientSensorCoverage = flowChannelCount === 0 && pressureChannelCount < 2

  let localisationState = 'Probable zone'
  let localisationReason =
    `Zone ${best.zone} matches hydraulic signatures best (D=${best.distance.toFixed(3)} σ` +
    `${alternate ? `, next zone ${alternate.zone} D=${alternate.distance.toFixed(3)} σ, sep ${(relativeMargin * 100).toFixed(1)}%` : ''}).`

  if (insufficientSensorCoverage || best.usableCount === 0) {
    localisationState = 'Insufficient evidence'
    localisationReason =
      'Insufficient independent comparable sensor channels to distinguish hydraulic candidate locations reliably.'
  } else if (!betterThanHealthy) {
    localisationState = 'Ambiguous location'
    localisationReason =
      `Best candidate Zone ${best.zone} (D=${best.distance.toFixed(3)} σ) does not improve fit over the healthy no-leak hypothesis (D₀=${healthyDistance.toFixed(3)} σ).`
  } else if (
    alternate &&
    (absoluteMargin < zoneAmbiguityAbsoluteMargin ||
      (alternate.distance > 0.25 && relativeMargin < zoneAmbiguityRelativeMargin))
  ) {
    localisationState = 'Ambiguous location'
    localisationReason =
      `Competing zones ${best.zone} (D=${best.distance.toFixed(3)} σ) and ${alternate.zone} (D=${alternate.distance.toFixed(3)} σ) are nearly indistinguishable (ΔD=${absoluteMargin.toFixed(3)} σ).`
  } else if (junctionAmbiguous && secondNodeInZone) {
    localisationReason +=
      bestZonePressureCount === 0
        ? ` Zone-level inference only: all pressure sensors in Zone ${best.zone} are offline.`
        : ` Zone-level inference reliable; junctions ${best.nodeId} and ${secondNodeInZone.nodeId} are hydraulically indistinguishable (ΔD=${junctionMargin.toFixed(4)} σ).`
  }

  return {
    best,
    alternate,
    margin: absoluteMargin,
    absoluteMargin,
    relativeMargin,
    healthyDistance: Number(healthyDistance.toFixed(4)),
    healthyDFlow: healthyMetrics.dFlow !== null ? Number(healthyMetrics.dFlow.toFixed(4)) : null,
    healthyDPressure: healthyMetrics.dPressure !== null ? Number(healthyMetrics.dPressure.toFixed(4)) : null,
    healthyImprovement: Number((healthyDistance - best.distance).toFixed(4)),
    betterThanHealthy,
    localisationState,
    localisationReason,
    junctionAmbiguous,
    secondNodeInZone: secondNodeInZone
      ? {
          candidateId: secondNodeInZone.candidateId,
          nodeId: secondNodeInZone.nodeId,
          distance: Number(secondNodeInZone.distance.toFixed(4)),
        }
      : null,
    junctionMargin,
    junctionRelativeMargin,
    zoneRankings: zoneRankings.slice(0, 5).map(entry => ({
      zone: entry.zone,
      candidateId: entry.bestCandidate.candidateId,
      nodeId: entry.bestCandidate.nodeId,
      profile: entry.bestCandidate.profile ?? null,
      leakLps: entry.bestCandidate.leakLps ?? null,
      distance: Number(entry.bestCandidate.distance.toFixed(4)),
      dFlow: entry.bestCandidate.dFlow !== null ? Number(entry.bestCandidate.dFlow.toFixed(4)) : null,
      dPressure: entry.bestCandidate.dPressure !== null ? Number(entry.bestCandidate.dPressure.toFixed(4)) : null,
      dOverall: Number(entry.bestCandidate.dOverall.toFixed(4)),
      usableCount: entry.bestCandidate.usableCount,
      missingSignatureCount: entry.bestCandidate.missingSignatureChannels.length,
    })),
    availableChannels: uniqueChannelIds,
    usableSensorCount: uniqueChannelIds.length,
    flowSensorCount: flowChannelCount,
    pressureSensorCount: pressureChannelCount,
    bestZonePressureCount,
    missingObservedChannels,
    stepsAggregated: stepsUsed,
  }
}

/**
 * Match observed demand-adjusted flow and pressure residuals against Neha's
 * pressure_signatures.csv using noise-standardized, modality-balanced
 * distances over equivalent non-null sensor sets.
 */
export function matchPressureSignature({
  step,
  stepObservations = null,
  observedResiduals = null,
  channelSigmas = null,
  sensorCatalog = null,
  flowResidualLps,
  pressureDeficitsM,
  signaturesByStep,
  flowNoiseSdLps = DEFAULT_FLOW_NOISE_SD_LPS,
  pressureNoiseSdM = DEFAULT_PRESSURE_NOISE_SD_M,
  zoneAmbiguityRelativeMargin = 0.05,
  zoneAmbiguityAbsoluteMargin = 0.04,
  junctionAmbiguityRelativeMargin = 0.05,
  junctionAmbiguityAbsoluteMargin = 0.05,
}) {
  if (!signaturesByStep) return null

  const flowSigmaFloor = Math.max(Number.isFinite(flowNoiseSdLps) && flowNoiseSdLps > 0 ? flowNoiseSdLps : DEFAULT_FLOW_NOISE_SD_LPS, MIN_UNCERTAINTY)
  const pressSigmaFloor = Math.max(Number.isFinite(pressureNoiseSdM) && pressureNoiseSdM > 0 ? pressureNoiseSdM : DEFAULT_PRESSURE_NOISE_SD_M, MIN_UNCERTAINTY)

  // Normalized multi-step or single-step 36-channel path
  const rawObsList =
    Array.isArray(stepObservations) && stepObservations.length > 0
      ? stepObservations
      : observedResiduals && typeof observedResiduals === 'object' && Number.isSafeInteger(step)
        ? [{ step, observedResiduals, channelSigmas }]
        : null

  if (rawObsList) {
    const validSteps = []
    const missingObsSet = new Set()
    const observedChannelMeta = new Map()

    for (const entry of rawObsList) {
      if (!entry || !Number.isSafeInteger(entry.step) || !entry.observedResiduals) continue
      const stepCands = signaturesByStep.get(entry.step)
      if (!Array.isArray(stepCands) || !stepCands.length) continue

      const stepByCandId = new Map()
      for (const cand of stepCands) {
        stepByCandId.set(cand.candidateId, cand)
      }

      const validPairs = []
      for (const [sensorId, residual] of Object.entries(entry.observedResiduals)) {
        if (typeof residual !== 'number' || !Number.isFinite(residual)) {
          missingObsSet.add(sensorId)
          continue
        }
        const isFlow = isFlowSensorId(sensorId, sensorCatalog)
        const rawSigma = entry.channelSigmas?.[sensorId]
        const baseSigma = isFlow ? flowSigmaFloor : pressSigmaFloor
        const sigma = Math.max(
          typeof rawSigma === 'number' && Number.isFinite(rawSigma) && rawSigma > 0 ? rawSigma : baseSigma,
          baseSigma,
          MIN_UNCERTAINTY
        )
        validPairs.push({ sensorId, obs: residual, isFlow, sigma })
        if (!observedChannelMeta.has(sensorId)) {
          observedChannelMeta.set(sensorId, {
            id: sensorId,
            kind: isFlow ? 'flow' : 'pressure',
            zone: sensorZoneFromId(sensorId, sensorCatalog),
          })
        }
      }

      if (validPairs.length) {
        validSteps.push({ step: entry.step, stepByCandId, validPairs })
      }
    }

    if (!validSteps.length) return null

    // Collect candidates present across every step in the matching window
    const candidateIds = [...validSteps[0].stepByCandId.keys()].filter(cid =>
      validSteps.every(st => st.stepByCandId.has(cid))
    )
    if (!candidateIds.length) return null

    // Identify total observed comparable pairs and check per-candidate completeness
    const allObservedPairKeys = []
    for (let sIdx = 0; sIdx < validSteps.length; sIdx++) {
      for (const p of validSteps[sIdx].validPairs) {
        allObservedPairKeys.push({ sIdx, ...p })
      }
    }

    const candCoverage = candidateIds.map(cid => {
      const missingSigSet = new Set()
      let covered = 0
      for (const pair of allObservedPairKeys) {
        const candRow = validSteps[pair.sIdx].stepByCandId.get(cid)
        const val = candRow?.residuals?.[pair.sensorId]
        if (typeof val === 'number' && Number.isFinite(val)) covered++
        else missingSigSet.add(pair.sensorId)
      }
      return { cid, covered, missingSignatureChannels: [...missingSigSet] }
    })

    const maxCovered = Math.max(...candCoverage.map(c => c.covered))
    if (maxCovered === 0) return null

    // Determine common comparable pairs across candidates that achieve max coverage
    const topCoverageCids = new Set(candCoverage.filter(c => c.covered === maxCovered).map(c => c.cid))
    const comparablePairs = allObservedPairKeys.filter(pair =>
      [...topCoverageCids].every(cid => {
        const val = validSteps[pair.sIdx].stepByCandId.get(cid)?.residuals?.[pair.sensorId]
        return typeof val === 'number' && Number.isFinite(val)
      })
    )
    if (!comparablePairs.length) return null

    let hQSq = 0
    let hQCnt = 0
    let hPSq = 0
    let hPCnt = 0
    for (const pair of comparablePairs) {
      const zH = pair.obs / pair.sigma
      if (pair.isFlow) {
        hQSq += zH * zH
        hQCnt++
      } else {
        hPSq += zH * zH
        hPCnt++
      }
    }
    const hDFlow = hQCnt > 0 ? Math.sqrt(hQSq / hQCnt) : null
    const hDPressure = hPCnt > 0 ? Math.sqrt(hPSq / hPCnt) : null
    const healthyMetrics = {
      dFlow: hDFlow,
      dPressure: hDPressure,
      dOverall: Math.sqrt((hQSq + hPSq) / (hQCnt + hPCnt)),
      distance: combineModalDistances(hDFlow, hDPressure),
    }

    const covLookup = new Map(candCoverage.map(c => [c.cid, c]))
    const scored = []
    for (const cid of candidateIds) {
      const cov = covLookup.get(cid)
      const incompleteSignature = !topCoverageCids.has(cid)
      let qSq = 0
      let qCnt = 0
      let pSq = 0
      let pCnt = 0
      let maxPressureDiffM = null
      let lastRow = null

      for (const pair of comparablePairs) {
        const row = validSteps[pair.sIdx].stepByCandId.get(cid)
        lastRow = row
        const exp = row?.residuals?.[pair.sensorId]
        if (typeof exp !== 'number' || !Number.isFinite(exp)) continue
        const z = (pair.obs - exp) / pair.sigma
        if (pair.isFlow) {
          qSq += z * z
          qCnt++
        } else {
          pSq += z * z
          pCnt++
          const absP = Math.abs(pair.obs - exp)
          if (maxPressureDiffM === null || absP > maxPressureDiffM) maxPressureDiffM = absP
        }
      }

      const usableCount = qCnt + pCnt
      if (!usableCount || !lastRow) continue
      const dFlow = qCnt > 0 ? Math.sqrt(qSq / qCnt) : null
      const dPressure = pCnt > 0 ? Math.sqrt(pSq / pCnt) : null
      const dOverall = Math.sqrt((qSq + pSq) / usableCount)
      const distance = combineModalDistances(dFlow, dPressure)

      scored.push({
        ...lastRow,
        usableCount,
        comparableTotal: comparablePairs.length,
        incompleteSignature,
        missingSignatureChannels: cov.missingSignatureChannels,
        dFlow: dFlow !== null ? Number(dFlow.toFixed(4)) : null,
        dPressure: dPressure !== null ? Number(dPressure.toFixed(4)) : null,
        dOverall: Number(dOverall.toFixed(4)),
        distance: Number(distance.toFixed(4)),
        normalizedRmse: Number(distance.toFixed(4)),
        maxPressureDiffM: maxPressureDiffM !== null ? Number(maxPressureDiffM.toFixed(4)) : null,
      })
    }

    if (!scored.length) return null
    scored.sort((a, b) => Number(a.incompleteSignature) - Number(b.incompleteSignature) || a.distance - b.distance)

    const bestZone = scored[0].zone
    const comparableChannelIds = new Set(comparablePairs.map(p => p.sensorId))
    const usableChannels = [...comparableChannelIds].map(id => observedChannelMeta.get(id)).filter(Boolean)
    const bestZonePressureCount = usableChannels.filter(ch => ch.kind === 'pressure' && ch.zone === bestZone).length

    return buildLocalisationOutcome({
      rankedCandidates: scored,
      bestZonePressureCount,
      healthyMetrics,
      usableChannels,
      missingObservedChannels: [...missingObsSet],
      stepsUsed: validSteps.map(s => s.step),
      zoneAmbiguityRelativeMargin,
      zoneAmbiguityAbsoluteMargin,
      junctionAmbiguityRelativeMargin,
      junctionAmbiguityAbsoluteMargin,
    })
  }

  // Legacy 4-channel path (Q0, P1, P2, P3) using standardized residual distances
  if (!Number.isSafeInteger(step)) return null
  const candidates = signaturesByStep.get(step)
  if (!Array.isArray(candidates) || !candidates.length) return null

  const hasFlow = typeof flowResidualLps === 'number' && Number.isFinite(flowResidualLps)
  const validPressures = [0, 1, 2].filter(
    idx => typeof pressureDeficitsM?.[idx] === 'number' && Number.isFinite(pressureDeficitsM[idx])
  )
  if (!hasFlow && !validPressures.length) return null

  const qSig = Math.max(channelSigmas?.Q0 ?? flowSigmaFloor, flowSigmaFloor, MIN_UNCERTAINTY)
  const pSigs = validPressures.map(idx =>
    Math.max(channelSigmas?.[`P${idx + 1}`] ?? pressSigmaFloor, pressSigmaFloor, MIN_UNCERTAINTY)
  )

  const hQSq = hasFlow ? (flowResidualLps / qSig) ** 2 : 0
  const hPSq = validPressures.reduce((acc, idx, pos) => acc + (pressureDeficitsM[idx] / pSigs[pos]) ** 2, 0)
  const hDFlow = hasFlow ? Math.sqrt(hQSq) : null
  const hDPressure = validPressures.length ? Math.sqrt(hPSq / validPressures.length) : null
  const healthyMetrics = {
    dFlow: hDFlow,
    dPressure: hDPressure,
    dOverall: Math.sqrt((hQSq + hPSq) / ((hasFlow ? 1 : 0) + validPressures.length)),
    distance: combineModalDistances(hDFlow, hDPressure),
  }

  const scored = candidates
    .map(cand => {
      const flowSig = cand.deltaFlowLps
      const pArr = cand.deltaP
      const canFlow = hasFlow && typeof flowSig === 'number' && Number.isFinite(flowSig)
      const candPs = validPressures.filter(idx => typeof pArr?.[idx] === 'number' && Number.isFinite(pArr[idx]))
      if (!canFlow && !candPs.length) return null

      const qSq = canFlow ? ((flowResidualLps - flowSig) / qSig) ** 2 : 0
      const pSq = candPs.reduce((acc, idx) => {
        const sPos = validPressures.indexOf(idx)
        return acc + ((pressureDeficitsM[idx] - pArr[idx]) / pSigs[sPos]) ** 2
      }, 0)

      const dFlow = canFlow ? Math.sqrt(qSq) : null
      const dPressure = candPs.length ? Math.sqrt(pSq / candPs.length) : null
      const usableCount = (canFlow ? 1 : 0) + candPs.length
      const dOverall = Math.sqrt((qSq + pSq) / usableCount)
      const distance = combineModalDistances(dFlow, dPressure)

      return {
        ...cand,
        usableCount,
        comparableTotal: (hasFlow ? 1 : 0) + validPressures.length,
        incompleteSignature: false,
        missingSignatureChannels: [],
        dFlow: dFlow !== null ? Number(dFlow.toFixed(4)) : null,
        dPressure: dPressure !== null ? Number(dPressure.toFixed(4)) : null,
        dOverall: Number(dOverall.toFixed(4)),
        distance: Number(distance.toFixed(4)),
        normalizedRmse: Number(distance.toFixed(4)),
        maxPressureDiffM: candPs.length
          ? Number(Math.max(...candPs.map(idx => Math.abs(pressureDeficitsM[idx] - pArr[idx]))).toFixed(4))
          : null,
      }
    })
    .filter(Boolean)

  if (!scored.length) return null
  scored.sort((a, b) => a.distance - b.distance)

  const usableChannels = [
    ...(hasFlow ? [{ id: 'Q0', kind: 'flow', zone: 'Q0' }] : []),
    ...validPressures.map(i => ({ id: `P${i + 1}`, kind: 'pressure', zone: ['A', 'B', 'C'][i] })),
  ]
  const missingChannels = [
    ...(!hasFlow ? ['Q0'] : []),
    ...[0, 1, 2].filter(i => !validPressures.includes(i)).map(i => `P${i + 1}`),
  ]

  return buildLocalisationOutcome({
    rankedCandidates: scored,
    bestZonePressureCount: validPressures.filter(i => ['A', 'B', 'C'][i] === scored[0].zone).length,
    healthyMetrics,
    usableChannels,
    missingObservedChannels: missingChannels,
    stepsUsed: [step],
    zoneAmbiguityRelativeMargin,
    zoneAmbiguityAbsoluteMargin,
    junctionAmbiguityRelativeMargin,
    junctionAmbiguityAbsoluteMargin,
  })
}

/**
 * Count distinct junctions dropping below serviceThresholdM (12.0 m) across
 * valid flagged interval starts using healthy_node_heads.csv and
 * candidate_node_heads.csv. Distinguishes 0 affected nodes from unknown/incomplete
 * impact when head data is missing.
 */
export function computeHydraulicImpact({
  healthyNodeHeadsByStep,
  candidateNodeHeadsByCandidate,
  candidateId,
  flaggedSteps,
  serviceThresholdM = 12.0,
  terminalStep = null,
}) {
  if (
    !candidateId ||
    !healthyNodeHeadsByStep ||
    !candidateNodeHeadsByCandidate ||
    !Array.isArray(flaggedSteps) ||
    !flaggedSteps.length
  ) {
    return null
  }
  const candByStep = candidateNodeHeadsByCandidate.get(candidateId)
  if (!candByStep) {
    return {
      candidateId,
      affectedNodeIds: [],
      affectedNodeCount: null,
      validServiceIntervals: 0,
      totalFlaggedIntervals: 0,
      pressureGapSteps: [],
      pressureCoveragePct: 0,
      minHealthyHeadM: null,
      minCandidateHeadM: null,
      maxPressureDeficitM: null,
      serviceThresholdM,
      impactAvailable: false,
      impactStatus: 'unknown_unavailable',
      impactExplanation: `Candidate ${candidateId} not found in candidate_node_heads table; hydraulic service impact unavailable.`,
    }
  }

  const intervalSteps = [...new Set(flaggedSteps)]
    .filter(st => Number.isSafeInteger(st) && st >= 0 && (terminalStep === null || st < terminalStep))
    .sort((a, b) => a - b)

  if (!intervalSteps.length) {
    return {
      candidateId,
      affectedNodeIds: [],
      affectedNodeCount: null,
      validServiceIntervals: 0,
      totalFlaggedIntervals: 0,
      pressureGapSteps: [],
      pressureCoveragePct: 0,
      minHealthyHeadM: null,
      minCandidateHeadM: null,
      maxPressureDeficitM: null,
      serviceThresholdM,
      impactAvailable: false,
      impactStatus: 'unknown_unavailable',
      impactExplanation: 'No valid completed interval starts available for node-head impact evaluation.',
    }
  }

  const affectedNodes = new Set()
  let validServiceIntervals = 0
  const pressureGapSteps = []
  let minHealthyHeadM = null
  let minCandidateHeadM = null
  let maxPressureDeficitM = null

  for (const step of intervalSteps) {
    const healthyHeads = healthyNodeHeadsByStep.get(step)
    const candHeads = candByStep.get(step)
    if (!healthyHeads || !candHeads || healthyHeads.size === 0 || healthyHeads.size !== candHeads.size) {
      pressureGapSteps.push(step)
      continue
    }

    let stepComplete = true
    const stepAffected = []
    let stepMinHealthy = null
    let stepMinCand = null
    let stepMaxDeficit = null

    for (const [nodeId, healthyHead] of healthyHeads.entries()) {
      const candHead = candHeads.get(nodeId)
      if (!Number.isFinite(healthyHead) || !Number.isFinite(candHead)) {
        stepComplete = false
        break
      }
      if (stepMinHealthy === null || healthyHead < stepMinHealthy) stepMinHealthy = healthyHead
      if (stepMinCand === null || candHead < stepMinCand) stepMinCand = candHead
      const deficit = healthyHead - candHead
      if (stepMaxDeficit === null || deficit > stepMaxDeficit) stepMaxDeficit = deficit
      if (healthyHead >= serviceThresholdM && candHead < serviceThresholdM) {
        stepAffected.push(nodeId)
      }
    }

    if (!stepComplete) {
      pressureGapSteps.push(step)
      continue
    }

    validServiceIntervals++
    for (const nodeId of stepAffected) affectedNodes.add(nodeId)
    if (stepMinHealthy !== null && (minHealthyHeadM === null || stepMinHealthy < minHealthyHeadM)) {
      minHealthyHeadM = stepMinHealthy
    }
    if (stepMinCand !== null && (minCandidateHeadM === null || stepMinCand < minCandidateHeadM)) {
      minCandidateHeadM = stepMinCand
    }
    if (stepMaxDeficit !== null && (maxPressureDeficitM === null || stepMaxDeficit > maxPressureDeficitM)) {
      maxPressureDeficitM = stepMaxDeficit
    }
  }

  const pressureCoveragePct = Number(((validServiceIntervals / intervalSteps.length) * 100).toFixed(1))

  if (validServiceIntervals === 0) {
    return {
      candidateId,
      affectedNodeIds: [],
      affectedNodeCount: null,
      validServiceIntervals: 0,
      totalFlaggedIntervals: intervalSteps.length,
      pressureGapSteps,
      pressureCoveragePct: 0,
      minHealthyHeadM: null,
      minCandidateHeadM: null,
      maxPressureDeficitM: null,
      serviceThresholdM,
      impactAvailable: false,
      impactStatus: 'unknown_unavailable',
      impactExplanation: `Missing or incomplete node-head records for all ${intervalSteps.length} flagged interval(s); affected junctions unknown.`,
    }
  }

  const impactStatus =
    pressureGapSteps.length > 0
      ? 'incomplete_partial'
      : affectedNodes.size > 0
        ? 'nodes_affected'
        : 'zero_impact'

  const minCandRounded = minCandidateHeadM !== null ? Number(minCandidateHeadM.toFixed(4)) : null
  const minHealthyRounded = minHealthyHeadM !== null ? Number(minHealthyHeadM.toFixed(4)) : null
  const maxDeficitRounded = maxPressureDeficitM !== null ? Number(maxPressureDeficitM.toFixed(4)) : null

  const impactExplanation =
    affectedNodes.size === 0
      ? pressureGapSteps.length > 0
        ? `0 newly affected junctions observed across ${validServiceIntervals}/${intervalSteps.length} complete intervals (${pressureGapSteps.length} interval gap(s)); min modelled head ${minCandRounded?.toFixed(2) ?? '—'} m (threshold ${serviceThresholdM} m).`
        : `0 junctions dropped below ${serviceThresholdM} m across ${validServiceIntervals}/${intervalSteps.length} complete intervals; all modelled junctions stayed >= ${minCandRounded?.toFixed(2) ?? '—'} m (max deficit ${maxDeficitRounded?.toFixed(3) ?? '—'} m).`
      : `${affectedNodes.size} distinct junction(s) dropped below ${serviceThresholdM} m across ${validServiceIntervals}/${intervalSteps.length} interval(s); min head ${minCandRounded?.toFixed(2) ?? '—'} m.`

  return {
    candidateId,
    affectedNodeIds: [...affectedNodes].sort(),
    affectedNodeCount: affectedNodes.size,
    validServiceIntervals,
    totalFlaggedIntervals: intervalSteps.length,
    pressureGapSteps,
    pressureCoveragePct,
    minHealthyHeadM: minHealthyRounded,
    minCandidateHeadM: minCandRounded,
    maxPressureDeficitM: maxDeficitRounded,
    serviceThresholdM,
    impactAvailable: true,
    impactStatus,
    impactExplanation,
  }
}

/**
 * Evaluate impact bounds across plausible candidates when localisation is
 * ambiguous or within-zone junctions are indistinguishable.
 */
export function computeAmbiguousImpactRange({
  healthyNodeHeadsByStep,
  candidateNodeHeadsByCandidate,
  candidateIds,
  flaggedSteps,
  serviceThresholdM = 12.0,
  terminalStep = null,
}) {
  const uniqueCids = [...new Set((candidateIds || []).filter(Boolean))]
  if (!uniqueCids.length) return null
  const results = uniqueCids
    .map(cid =>
      computeHydraulicImpact({
        healthyNodeHeadsByStep,
        candidateNodeHeadsByCandidate,
        candidateId: cid,
        flaggedSteps,
        serviceThresholdM,
        terminalStep,
      })
    )
    .filter(r => r && r.impactAvailable)

  if (!results.length) return null
  const counts = results.map(r => r.affectedNodeCount)
  const minHeads = results.map(r => r.minCandidateHeadM).filter(v => v !== null)
  const maxDefs = results.map(r => r.maxPressureDeficitM).filter(v => v !== null)

  return {
    candidatesEvaluated: results.map(r => r.candidateId),
    minAffectedNodes: Math.min(...counts),
    maxAffectedNodes: Math.max(...counts),
    minCandidateHeadM: minHeads.length ? Math.min(...minHeads) : null,
    maxPressureDeficitM: maxDefs.length ? Math.max(...maxDefs) : null,
    uncertain: true,
  }
}
