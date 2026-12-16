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
    byRun.get(row.run).push({
      run: row.run,
      step: row.step,
      flow_lps: row.flow_lps,
      head_m: Array.isArray(row.head_m) ? [...row.head_m] : [null, null, null],
    })
  }
  for (const list of byRun.values()) {
    list.sort((a, b) => a.step - b.step)
  }
  return byRun
}

/**
 * Build a unified, validated Digital Twin context from Member 2's output bundle
 * without modifying or duplicating source simulation files.
 */
export function buildDigitalTwinContext({
  manifest,
  geography,
  networkGeojson,
  landmarksGeojson,
  nodesCsv,
  pipesCsv,
  sensorsCsv,
  healthyBaseline,
  normalBaseline,
  exampleRuns,
  exampleScenariosCsv,
  blindRuns,
  pressureSignaturesCsv,
  healthyNodeHeadsCsv,
  candidateNodeHeadsCsv,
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

  // Prefer the validated Digital Twin network.geojson for map rendering
  const network = {
    ...parsedNetwork,
    geojson: networkGeojson?.type === 'FeatureCollection' ? networkGeojson : parsedNetwork.geojson,
    simulated: Boolean(manifest.simulated),
    bundle: manifest.bundle,
  }

  const landmarks = (landmarksGeojson?.features ?? [])
    .filter(f => f?.geometry?.type === 'Point' && Array.isArray(f.geometry.coordinates))
    .map(f => [f.properties?.name || '', f.geometry.coordinates[0], f.geometry.coordinates[1]])

  const scenarioMeta = new Map()
  for (const row of parseCsvTable(exampleScenariosCsv)) {
    if (row.run) {
      scenarioMeta.set(row.run, {
        run: row.run,
        scenario: row.scenario,
        offlineSensor: row.offline_sensor || null,
        leakBasis: row.leak_basis || 'none',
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
    if (!signaturesByStep.has(step)) signaturesByStep.set(step, [])
    signaturesByStep.get(step).push({
      candidateId: row.candidate_id,
      zone: row.zone,
      nodeId: row.node_id,
      leakAreaM2: Number(row.leak_area_m2),
      step,
      deltaFlowLps: Number(row.delta_flow_lps),
      deltaP: [Number(row.delta_p1_m), Number(row.delta_p2_m), Number(row.delta_p3_m)],
      leakBasis: row.leak_basis,
      severity: row.severity,
      nominalLeakLps: row.nominal_leak_lps ? Number(row.nominal_leak_lps) : null,
    })
  }

  const healthyNodeHeadsByStep = new Map()
  for (const row of parseCsvTable(healthyNodeHeadsCsv)) {
    const step = Number(row.step)
    const head = Number(row.pressure_head_m)
    if (!Number.isSafeInteger(step) || !row.node_id || !Number.isFinite(head)) continue
    if (!healthyNodeHeadsByStep.has(step)) healthyNodeHeadsByStep.set(step, new Map())
    healthyNodeHeadsByStep.get(step).set(row.node_id, head)
  }

  const candidateNodeHeadsByCandidate = new Map()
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

  const demandAllocation = parseCsvTable(demandAllocationCsv).map(row => ({
    nodeId: row.node_id,
    domesticLps: Number(row.domestic_lps),
    nonDomesticLps: Number(row.non_domestic_lps),
    industrialLps: Number(row.industrial_lps),
    totalLps: Number(row.total_lps),
  }))

  return {
    bundle: manifest.bundle,
    manifest,
    geography,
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
  flowResidualLps,
  pressureDeficitsM,
  signaturesByStep,
}) {
  if (!signaturesByStep || !Number.isSafeInteger(step)) return null
  const candidates = signaturesByStep.get(step)
  if (!Array.isArray(candidates) || !candidates.length) return null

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
