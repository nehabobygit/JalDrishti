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

  const healthyNodeHeadsByStep = new Map()
  if (healthyNodeHeadsCsv) {
    for (const row of parseCsvTable(healthyNodeHeadsCsv)) {
      const step = Number(row.step)
      const head = Number(row.pressure_head_m)
      if (!Number.isSafeInteger(step) || !row.node_id || !Number.isFinite(head)) continue
      if (!healthyNodeHeadsByStep.has(step)) healthyNodeHeadsByStep.set(step, new Map())
      healthyNodeHeadsByStep.get(step).set(row.node_id, head)
    }
  }

  const candidateNodeHeadsByCandidate = new Map()
  if (candidateNodeHeadsCsv) {
    for (const row of parseCsvTable(candidateNodeHeadsCsv)) {
      const step = Number(row.step)
      const head = Number(row.pressure_head_m)
      if (!row.candidate_id || !Number.isSafeInteger(step) || !row.node_id || !Number.isFinite(head)) continue
      if (!candidateNodeHeadsByCandidate.has(row.candidate_id)) {
        candidateNodeHeadsByCandidate.set(row.candidate_id, new Map())
      }
      const byStep = candidateNodeHeadsByCandidate.get(row.candidate_id)
      if (!byStep.has(step)) byStep.set(step, new Map())
      byStep.get(step).set(row.node_id, head)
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
    sensorCoverage,
    leakSensorSensitivity,
    demandAllocation,
  }
}

const FLOW_NOISE_SCALE_LPS = 0.06
const PRESSURE_NOISE_SCALE_M = 0.08

/**
 * Match observed flow/pressure residuals at a simulation step against Neha's
 * precomputed pressure_signatures.csv library using available non-null channels.
 */
export function matchPressureSignature({
  step,
  observedResiduals = null,
  sensorCatalog = null,
  flowResidualLps,
  pressureDeficitsM,
  signaturesByStep,
}) {
  if (!signaturesByStep || !Number.isSafeInteger(step)) return null
  const candidates = signaturesByStep.get(step)
  if (!Array.isArray(candidates) || !candidates.length) return null

  if (observedResiduals && typeof observedResiduals === 'object') {
    const validFlowIds = []
    const validPressureIds = []
    for (const [sensorId, residual] of Object.entries(observedResiduals)) {
      if (typeof residual !== 'number' || !Number.isFinite(residual)) continue
      const isFlow = sensorCatalog?.get?.(sensorId)?.kind === 'flow' || sensorId === 'Q0' || sensorId.endsWith('-Q0')
      if (isFlow) validFlowIds.push(sensorId)
      else validPressureIds.push(sensorId)
    }
    if (!validFlowIds.length && !validPressureIds.length) return null

    const obsNorm = Math.sqrt(validPressureIds.reduce((sum, id) => sum + observedResiduals[id] ** 2, 0))
    const scored = candidates.map(cand => {
      const candRes = cand.residuals || {}
      let sqErr = 0
      let count = 0
      for (const id of validFlowIds) {
        const exp = candRes[id]
        if (!Number.isFinite(exp)) continue
        const obs = observedResiduals[id]
        const relFlowErr = Math.abs(obs - exp) / Math.max(Math.abs(obs), Math.abs(exp), FLOW_NOISE_SCALE_LPS)
        sqErr += (relFlowErr * 4) ** 2
        count++
      }
      const pressureDiffs = []
      for (const id of validPressureIds) {
        const exp = candRes[id]
        if (!Number.isFinite(exp)) continue
        const obs = observedResiduals[id]
        sqErr += ((obs - exp) / PRESSURE_NOISE_SCALE_M) ** 2
        pressureDiffs.push(Math.abs(obs - exp))
        count++
      }
      if (!count) {
        return { ...cand, normalizedRmse: Number.POSITIVE_INFINITY, maxPressureDiffM: null }
      }
      let directionPenalty = 0
      if (obsNorm >= 0.25 && validPressureIds.length >= 2) {
        const candNorm = Math.sqrt(
          validPressureIds.reduce((sum, id) => sum + (Number.isFinite(candRes[id]) ? candRes[id] ** 2 : 0), 0)
        )
        if (candNorm > 0) {
          const dot = validPressureIds.reduce(
            (sum, id) => sum + observedResiduals[id] * (Number.isFinite(candRes[id]) ? candRes[id] : 0),
            0
          )
          const cosine = Math.max(-1, Math.min(1, dot / (obsNorm * candNorm)))
          directionPenalty = (1 - cosine) * 25
        } else {
          directionPenalty = 25
        }
      }
      return {
        ...cand,
        normalizedRmse: Math.sqrt(sqErr / count) + directionPenalty,
        maxPressureDiffM: pressureDiffs.length ? Math.max(...pressureDiffs) : null,
      }
    }).filter(item => Number.isFinite(item.normalizedRmse))

    if (!scored.length) return null
    scored.sort((a, b) => a.normalizedRmse - b.normalizedRmse)
    const best = scored[0]
    const alternate = scored.find(item => item.zone !== best.zone) ?? null
    const margin = alternate ? Number((alternate.normalizedRmse - best.normalizedRmse).toFixed(3)) : null
    return {
      best,
      alternate,
      margin,
      availableChannels: [...validFlowIds, ...validPressureIds],
    }
  }

  const hasFlow = typeof flowResidualLps === 'number' && Number.isFinite(flowResidualLps)
  const validPressures = [0, 1, 2].filter(
    idx => typeof pressureDeficitsM?.[idx] === 'number' && Number.isFinite(pressureDeficitsM[idx])
  )
  if (!hasFlow && !validPressures.length) return null

  const obsNorm = Math.sqrt(
    validPressures.reduce((sum, idx) => sum + pressureDeficitsM[idx] ** 2, 0)
  )

  const scored = candidates.map(cand => {
    let sqErr = 0
    let count = 0
    if (hasFlow) {
      const relFlowErr = Math.abs(flowResidualLps - cand.deltaFlowLps) / Math.max(Math.abs(flowResidualLps), Math.abs(cand.deltaFlowLps), FLOW_NOISE_SCALE_LPS)
      sqErr += (relFlowErr * 4) ** 2
      count++
    }
    for (const idx of validPressures) {
      sqErr += ((pressureDeficitsM[idx] - cand.deltaP[idx]) / PRESSURE_NOISE_SCALE_M) ** 2
      count++
    }
    // Enforce branch pressure-pattern direction alignment when pressure drop is significant
    let directionPenalty = 0
    if (obsNorm >= 0.25 && validPressures.length >= 2) {
      const candNorm = Math.sqrt(validPressures.reduce((sum, idx) => sum + cand.deltaP[idx] ** 2, 0))
      if (candNorm > 0) {
        const dot = validPressures.reduce((sum, idx) => sum + pressureDeficitsM[idx] * cand.deltaP[idx], 0)
        const cosine = Math.max(-1, Math.min(1, dot / (obsNorm * candNorm)))
        directionPenalty = (1 - cosine) * 25
      } else {
        directionPenalty = 25
      }
    }
    const normalizedRmse = Math.sqrt(sqErr / count) + directionPenalty
    const maxPressureDiffM = validPressures.length
      ? Math.max(...validPressures.map(idx => Math.abs(pressureDeficitsM[idx] - cand.deltaP[idx])))
      : null
    return {
      ...cand,
      normalizedRmse,
      maxPressureDiffM,
    }
  })

  scored.sort((a, b) => a.normalizedRmse - b.normalizedRmse)
  const best = scored[0]
  const alternate = scored.find(item => item.zone !== best.zone) ?? null
  const margin = alternate ? Number((alternate.normalizedRmse - best.normalizedRmse).toFixed(3)) : null

  return {
    best,
    alternate,
    margin,
    availableChannels: [
      ...(hasFlow ? ['Q0'] : []),
      ...validPressures.map(i => `P${i + 1}`),
    ],
  }
}

/**
 * Count distinct junctions dropping below serviceThresholdM (12.0 m) across
 * flagged intervals using healthy_node_heads.csv and candidate_node_heads.csv.
 */
export function computeHydraulicImpact({
  healthyNodeHeadsByStep,
  candidateNodeHeadsByCandidate,
  candidateId,
  flaggedSteps,
  serviceThresholdM = 12.0,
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
  if (!candByStep) return null

  const affectedNodes = new Set()
  let validServiceIntervals = 0
  const pressureGapSteps = []

  for (const step of flaggedSteps) {
    const healthyHeads = healthyNodeHeadsByStep.get(step)
    const candHeads = candByStep.get(step)
    if (!healthyHeads || !candHeads || healthyHeads.size === 0) {
      pressureGapSteps.push(step)
      continue
    }
    let stepComplete = true
    for (const [nodeId, healthyHead] of healthyHeads.entries()) {
      const candHead = candHeads.get(nodeId)
      if (!Number.isFinite(healthyHead) || !Number.isFinite(candHead)) {
        stepComplete = false
        break
      }
      if (healthyHead >= serviceThresholdM && candHead < serviceThresholdM) {
        affectedNodes.add(nodeId)
      }
    }
    if (stepComplete) validServiceIntervals++
    else pressureGapSteps.push(step)
  }

  return {
    affectedNodeIds: [...affectedNodes].sort(),
    affectedNodeCount: affectedNodes.size,
    validServiceIntervals,
    pressureGapSteps,
  }
}
