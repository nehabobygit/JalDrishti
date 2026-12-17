const BASE_URL = (typeof import.meta !== 'undefined' ? import.meta.env?.VITE_BACKEND_URL : '')?.trim().replace(/\/+$/, '') || ''
const OFFLINE_COOLDOWN_MS = 15_000

let offlineUntil = 0
const sentReadingBatchKeys = new Set()
const syncedIncidentSignatures = new Map()
const liveStepTimestamps = new Map()

export function isBackendEnabled() {
  return Boolean(BASE_URL)
}

export function getBackendBaseUrl() {
  return BASE_URL
}

export function resetBackendSyncCache() {
  sentReadingBatchKeys.clear()
  syncedIncidentSignatures.clear()
  liveStepTimestamps.clear()
  offlineUntil = 0
}

function classifySource({ live, source }) {
  if (live) return 'live_esp32'
  if (source === 'espDemo') return 'esp32_demo'
  if (source === 'custom') return 'imported_log'
  return 'simulation'
}

function resolveTimestamp({ live, runId, step, stepSeconds = 300 }) {
  const safeStep = Number.isSafeInteger(step) && step >= 0 ? step : 0
  if (live) {
    const key = `${runId}:${safeStep}`
    if (!liveStepTimestamps.has(key)) {
      liveStepTimestamps.set(key, new Date().toISOString())
      if (liveStepTimestamps.size > 400) {
        liveStepTimestamps.delete(liveStepTimestamps.keys().next().value)
      }
    }
    return liveStepTimestamps.get(key)
  }
  const baseMs = Date.UTC(2026, 0, 1, 0, 0, 0)
  return new Date(baseMs + safeStep * stepSeconds * 1000).toISOString()
}

async function safeRequest(path, options = {}, { bypassCooldown = false } = {}) {
  if (!BASE_URL) return { ok: false, disabled: true, data: null }
  if (!bypassCooldown && Date.now() < offlineUntil) {
    return { ok: false, offline: true, data: null }
  }
  try {
    const response = await fetch(`${BASE_URL}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    })
    offlineUntil = 0
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      return { ok: false, status: response.status, error: data?.error || `HTTP ${response.status}`, data }
    }
    return { ok: true, status: response.status, data }
  } catch {
    offlineUntil = Date.now() + OFFLINE_COOLDOWN_MS
    return { ok: false, offline: true, data: null }
  }
}

export function buildReadingRecords({ sample, live = false, source = 'simulation', sensors = [], stepSeconds = 300 }) {
  if (!sample || typeof sample.run !== 'string' || !Number.isSafeInteger(sample.step)) return []
  const sourceType = classifySource({ live, source })
  const timestamp = resolveTimestamp({ live, runId: sample.run, step: sample.step, stepSeconds })
  const sensorMap = new Map(Array.isArray(sensors) ? sensors.map(s => [s.id, s]) : [])

  if (sample.sensors && typeof sample.sensors === 'object' && !Array.isArray(sample.sensors)) {
    return Object.entries(sample.sensors).map(([sensorId, value]) => {
      const meta = sensorMap.get(sensorId)
      const isFlow = meta?.kind === 'flow' || sensorId === 'Q0' || sensorId.endsWith('-Q0')
      const zone = meta?.zone || (sensorId.includes('-') ? sensorId.split('-')[1] : 'UNKNOWN')
      return {
        timestamp,
        zone_id: zone || 'UNKNOWN',
        sensor_id: sensorId,
        sensor_type: isFlow ? 'flow' : 'pressure',
        value: typeof value === 'number' && Number.isFinite(value) ? value : null,
        unit: meta?.unit || (isFlow ? 'L/s' : 'm'),
        source: sourceType,
        run_id: sample.run,
      }
    })
  }

  const fourChannelIds = [
    { id: 'Q0', type: 'flow', unit: 'L/s', zone: 'INLET', val: sample.flow_lps },
    { id: 'P1', type: 'pressure', unit: 'm', zone: 'A', val: sample.head_m?.[0] },
    { id: 'P2', type: 'pressure', unit: 'm', zone: 'B', val: sample.head_m?.[1] },
    { id: 'P3', type: 'pressure', unit: 'm', zone: 'C', val: sample.head_m?.[2] },
  ]
  return fourChannelIds.map(ch => ({
    timestamp,
    zone_id: ch.zone,
    sensor_id: ch.id,
    sensor_type: ch.type,
    value: typeof ch.val === 'number' && Number.isFinite(ch.val) ? ch.val : null,
    unit: ch.unit,
    source: sourceType,
    run_id: sample.run,
  }))
}

export async function syncSensorSample({ sample, live = false, source = 'simulation', sensors = [], stepSeconds = 300 }) {
  if (!BASE_URL || !sample || typeof sample.run !== 'string' || !Number.isSafeInteger(sample.step)) {
    return { ok: false, skipped: true }
  }
  const sourceType = classifySource({ live, source })
  const batchKey = `${sourceType}:${sample.run}:${sample.step}`
  if (sentReadingBatchKeys.has(batchKey)) {
    return { ok: true, deduplicated: true }
  }
  const readings = buildReadingRecords({ sample, live, source, sensors, stepSeconds })
  if (!readings.length) return { ok: false, skipped: true }

  const res = await safeRequest('/api/readings', {
    method: 'POST',
    body: JSON.stringify({ readings }),
  })
  if (res.ok) {
    sentReadingBatchKeys.add(batchKey)
    if (sentReadingBatchKeys.size > 1000) {
      sentReadingBatchKeys.delete(sentReadingBatchKeys.keys().next().value)
    }
  }
  return res
}

export async function syncLeakIncidents({ analysis, sessionIncidents = [], live = false, source = 'simulation', step = 0, stepSeconds = 300 }) {
  if (!BASE_URL || !analysis) return []
  const sourceType = classifySource({ live, source })
  const stats = analysis.statisticalEvidence

  const queuePriorityByKey = new Map()
  for (const item of sessionIncidents) {
    if (item?.zone && Number.isFinite(item.priority)) {
      queuePriorityByKey.set(`${item.run || analysis.run || 'unknown'}:${item.zone}`, item.priority)
    }
  }

  const candidates = []
  if (Array.isArray(analysis.incidents) && analysis.incidents.length > 0) {
    for (const inc of analysis.incidents) {
      if (inc?.zone) candidates.push(inc)
    }
  } else if (analysis.status === 'Suspected leak' && analysis.zone) {
    candidates.push({
      run: analysis.run,
      zone: analysis.zone,
      status: analysis.recoveryStatus === 'recovered' ? 'recovered' : 'Suspected leak',
      lossLitres: analysis.lossLitres,
      financialImpactInr: analysis.financialImpactInr,
      priority: analysis.priority,
      firstDetectionStep: stats?.firstDetectionStep ?? step,
    })
  }

  const results = []
  for (const inc of candidates) {
    const runId = inc.run || analysis.run || (live ? 'live' : source)
    if (!runId) continue
    const incidentKey = `${sourceType}:${runId}:${inc.zone}`
    const priorityScore =
      queuePriorityByKey.get(`${runId}:${inc.zone}`) ??
      inc.priority ??
      analysis.priority ??
      0
    const isPrimaryZone = inc.zone === analysis.zone
    const payload = {
      incident_key: incidentKey,
      detected_at: resolveTimestamp({
        live,
        runId,
        step: Number.isSafeInteger(inc.firstDetectionStep) ? inc.firstDetectionStep : step,
        stepSeconds,
      }),
      zone_id: inc.zone,
      candidate_junction: isPrimaryZone ? (analysis.candidateNode ?? null) : null,
      observed_flow: isPrimaryZone ? (stats?.observedFlowLps ?? analysis.latestResiduals?.observedFlowLps ?? null) : null,
      expected_flow: isPrimaryZone ? (stats?.adjustedExpectedFlowLps ?? stats?.expectedFlowLps ?? null) : null,
      residual: isPrimaryZone ? (stats?.flowResidualLps ?? analysis.latestResiduals?.flowResidualLps ?? null) : null,
      cusum: isPrimaryZone ? (stats?.cusumValue ?? inc.peakCusum ?? null) : (inc.peakCusum ?? null),
      estimated_loss: typeof inc.lossLitres === 'number' ? inc.lossLitres : null,
      estimated_cost: typeof inc.financialImpactInr === 'number' ? inc.financialImpactInr : (isPrimaryZone ? analysis.financialImpactInr ?? null : null),
      priority_score: Number.isFinite(priorityScore) ? priorityScore : 0,
      status: inc.status === 'recovered' ? 'Recovered' : 'Suspected leak',
      source: sourceType,
      run_id: runId,
    }

    const sig = JSON.stringify([
      payload.candidate_junction,
      payload.estimated_loss,
      payload.estimated_cost,
      payload.priority_score,
      payload.status,
      payload.cusum,
    ])
    if (syncedIncidentSignatures.get(incidentKey) === sig) {
      continue
    }

    const res = await safeRequest('/api/incidents', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
    if (res.ok) {
      syncedIncidentSignatures.set(incidentKey, sig)
    }
    results.push(res)
  }

  return results
}

export async function fetchIncidentHistory() {
  return safeRequest('/api/inspection-queue', { method: 'GET' }, { bypassCooldown: true })
}

export async function updateIncidentRepairStatus(incidentId, repairStatus) {
  return safeRequest(
    `/api/incidents/${incidentId}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ repair_status: repairStatus }),
    },
    { bypassCooldown: true }
  )
}
