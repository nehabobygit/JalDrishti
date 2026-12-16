import { analyzeTelemetryRun, DEFAULT_DETECTOR_CONFIG } from './analyticsEngine.js'

export const FREEZE_PREDICTION_SCHEMA_VERSION = 2

/**
 * Evaluate one opaque blind run strictly causally across steps 0..N-1 using
 * analyzeTelemetryRun, preserving confirmed incidents even after recovery and
 * never inferring labels from run identifiers or future observations.
 */
export function extractCausalRunPrediction(
  runRows,
  {
    reference = [],
    network = null,
    digitalTwin = null,
    detectorConfig = DEFAULT_DETECTOR_CONFIG,
    mode = 'combined',
  } = {}
) {
  if (!Array.isArray(runRows) || !runRows.length) return null

  const sortedRows = [...runRows].sort((a, b) => a.step - b.step)
  const runId = String(sortedRows[0].run)
  const sampleSeconds = digitalTwin?.manifest?.sample_seconds ?? 300
  const terminalStep =
    Array.isArray(digitalTwin?.manifest?.steps) && digitalTwin.manifest.steps.length >= 2
      ? Math.max(...digitalTwin.manifest.steps)
      : null

  // Causal prefix replay across every step in chronological order
  const stepPredictions = []
  let finalResult = null
  const seenMissingSensors = new Set()

  for (let i = 0; i < sortedRows.length; i++) {
    const rawPrefix = sortedRows.slice(0, i + 1)
    const prefixHistory =
      mode === 'flow_only'
        ? rawPrefix.map(row => ({
            ...row,
            sensors: row.sensors
              ? Object.fromEntries(
                  Object.entries(row.sensors).filter(([id]) => id === 'Q0' || id.endsWith('-Q0'))
                )
              : undefined,
            head_m: row.head_m ? [null, null, null] : undefined,
          }))
        : rawPrefix

    const activeNetwork =
      mode === 'flow_only' && network?.sensors
        ? {
            ...network,
            sensors: network.sensors.filter(s => s.kind === 'flow' || s.legacyId === 'Q0'),
          }
        : network

    const activeTwin =
      mode === 'flow_only' && digitalTwin
        ? {
            ...digitalTwin,
            manifest: digitalTwin.manifest?.sensors
              ? {
                  ...digitalTwin.manifest,
                  sensors: Object.fromEntries(
                    Object.entries(digitalTwin.manifest.sensors).filter(
                      ([id, spec]) => spec?.kind === 'flow' || id === 'Q0' || id.endsWith('-Q0')
                    )
                  ),
                }
              : digitalTwin.manifest,
            // Strip hydraulic node-head pressure impact in strict flow-only mode
            healthyNodeHeadsByStep: null,
            candidateNodeHeadsByCandidate: null,
          }
        : digitalTwin

    const res = analyzeTelemetryRun({
      history: prefixHistory,
      reference,
      network: activeNetwork,
      digitalTwin: activeTwin,
      config: detectorConfig,
    })

    const latestDiag = res.stepDiagnostics?.at(-1)
    for (const ch of latestDiag?.missingChannels ?? []) {
      seenMissingSensors.add(ch)
    }
    if (res.missingChannels) {
      for (const ch of res.missingChannels) seenMissingSensors.add(ch)
    }

    const activeOrRecovered = res.incidents?.[0] ?? res.preservedIncidents?.[0] ?? null
    const maxCusum = res.cusum
      ? Number(Math.max(0, ...Object.values(res.cusum).map(c => c.cusum ?? 0)).toFixed(4))
      : 0

    stepPredictions.push({
      run: runId,
      step: sortedRows[i].step,
      status: res.status,
      is_confirmed_leak: Boolean(activeOrRecovered || res.status === 'Suspected leak'),
      confirmed_zone: activeOrRecovered?.zone ?? (res.status === 'Suspected leak' ? res.zone : null),
      top_zone: latestDiag?.topZoneId ?? null,
      recovery_status: res.recoveryStatus ?? 'none',
      candidate_id: res.candidateId ?? null,
      candidate_node: res.candidateNode ?? null,
      localisation_state: res.localisationState ?? null,
      flow_cusum_max: maxCusum,
      active_incidents_count: (res.preservedIncidents ?? []).filter(inc => inc.status === 'active').length,
      missing_channels: [...(latestDiag?.missingChannels ?? [])],
      cumulative_loss_litres: res.lossLitres ?? null,
    })

    if (i === sortedRows.length - 1) {
      finalResult = res
    }
  }

  const finalIncidents = Array.isArray(finalResult?.incidents) ? finalResult.incidents : []
  const primaryIncident = finalIncidents[0] ?? null

  // Predicted leak reflects confirmed episode history (including recovered leaks), never final step alone
  const predictedIsLeak = Boolean(primaryIncident || finalResult?.status === 'Suspected leak')

  // First confirmed detection step must come strictly from confirmed incident history (not first Z > k)
  const firstConfirmedStepDiag = stepPredictions.find(s => s.is_confirmed_leak)
  const firstDetectionStep = predictedIsLeak
    ? primaryIncident?.firstDetectionStep ?? firstConfirmedStepDiag?.step ?? null
    : null
  const firstAbnormalStep = predictedIsLeak
    ? primaryIncident?.firstAbnormalStep ?? null
    : null
  const estimatedOnsetStep = predictedIsLeak
    ? primaryIncident?.estimatedOnsetStep ?? firstAbnormalStep
    : null

  const estimatedStopStepExclusive = (() => {
    if (!predictedIsLeak) return null
    if (primaryIncident?.lastAbnormalStep != null) {
      if (primaryIncident.status === 'recovered' || (terminalStep !== null && primaryIncident.lastAbnormalStep < terminalStep)) {
        return Math.min(
          terminalStep ?? primaryIncident.lastAbnormalStep + 1,
          primaryIncident.lastAbnormalStep + 1
        )
      }
      return terminalStep ?? primaryIncident.lastAbnormalStep + 1
    }
    return terminalStep ?? sortedRows.at(-1).step + 1
  })()

  const estimatedLossLitres = predictedIsLeak
    ? primaryIncident?.lossLitres ?? finalResult?.lossLitres ?? null
    : null
  const estimatedDurationSeconds = predictedIsLeak
    ? primaryIncident?.observedDurationSec ?? finalResult?.observedDurationSec ?? null
    : null
  const estimatedDischargeLps =
    predictedIsLeak &&
    estimatedLossLitres !== null &&
    estimatedDurationSeconds !== null &&
    estimatedDurationSeconds > 0
      ? Number((estimatedLossLitres / estimatedDurationSeconds).toFixed(4))
      : null

  const predictedZone = predictedIsLeak
    ? primaryIncident?.zone ?? finalResult?.zone ?? null
    : finalResult?.zone ?? null
  const predictedAltZone = finalResult?.alternative ?? null

  // Compatible general scenario label without inventing specific unobservable sub-labels
  const predictedScenario = predictedIsLeak
    ? 'leak'
    : finalResult?.status === 'Normal'
      ? 'normal'
      : finalResult?.status === 'Review needed'
        ? 'review_needed'
        : 'insufficient_evidence'

  const predictedFailedSensors = [...seenMissingSensors].sort()

  const runPredictedImpactCount = predictedIsLeak
    ? primaryIncident?.affectedNodes ?? finalResult?.affectedNodes ?? null
    : null
  const runAffectedIds =
    predictedIsLeak && runPredictedImpactCount !== null
      ? primaryIncident?.affectedNodeIds ?? finalResult?.affectedNodeIds ?? []
      : null

  const expectedFlowSlots = sortedRows.length * (digitalTwin?.manifest?.stats?.flow_sensors ?? 9)
  const validFlowReadings = sortedRows.reduce((acc, r) => {
    if (!r.sensors) return acc
    return acc + Object.entries(r.sensors).filter(([k, v]) => (k === 'Q0' || k.endsWith('-Q0')) && typeof v === 'number' && Number.isFinite(v)).length
  }, 0)
  const overallChannelCoveragePct =
    expectedFlowSlots > 0 ? Number(((validFlowReadings / expectedFlowSlots) * 100).toFixed(1)) : null

  const summary = {
    run: runId,
    // Legacy compatibility keys for evaluatePredictions & UI
    status: predictedIsLeak && finalResult.status === 'Review needed' ? 'Suspected leak' : finalResult.status,
    zone: predictedZone,
    detect_step: firstDetectionStep,
    lossLitres: estimatedLossLitres,
    affectedNodes: runPredictedImpactCount,
    priority: predictedIsLeak ? primaryIncident?.priority ?? finalResult?.priority ?? null : null,
    // Phase 6 canonical schema
    predicted_status: finalResult.status,
    predicted_is_leak: predictedIsLeak,
    predicted_scenario: predictedScenario,
    predicted_zone: predictedZone,
    predicted_alternative_zone: predictedAltZone,
    predicted_junction: predictedIsLeak ? finalResult?.candidateNode ?? null : null,
    candidate_id: predictedIsLeak ? primaryIncident?.candidateId ?? finalResult?.candidateId ?? null : null,
    junction_ambiguous: predictedIsLeak ? Boolean(finalResult?.junctionAmbiguous) : null,
    first_abnormal_step: firstAbnormalStep,
    first_detection_step: firstDetectionStep,
    estimated_onset_step: estimatedOnsetStep,
    estimated_stop_step_exclusive: estimatedStopStepExclusive,
    estimated_duration_seconds: estimatedDurationSeconds,
    estimated_loss_litres: estimatedLossLitres,
    estimated_discharge_lps: estimatedDischargeLps,
    estimated_cost_inr: predictedIsLeak
      ? primaryIncident?.financialImpactInr ?? finalResult?.financialImpactInr ?? null
      : null,
    affected_junctions: runAffectedIds !== null ? runAffectedIds.join('|') : null,
    affected_node_count: runPredictedImpactCount,
    predicted_failed_sensor: predictedFailedSensors.length ? predictedFailedSensors.join('|') : null,
    missing_sensor_count: predictedFailedSensors.length,
    localisation_state: finalResult?.localisationState ?? null,
    priority_score: predictedIsLeak ? primaryIncident?.priority ?? finalResult?.priority ?? null : null,
    classification_reason: finalResult.reason,
    recovery_status: finalResult?.recoveryStatus ?? 'none',
    data_coverage: predictedIsLeak
      ? primaryIncident?.dataCoveragePct ?? finalResult?.dataCoveragePct ?? overallChannelCoveragePct
      : overallChannelCoveragePct,
    sample_seconds: sampleSeconds,
  }

  return { summary, stepPredictions }
}

/**
 * Process an entire grouped or flat blind dataset chronologically per run.
 * Throws cleanly on duplicate (run, step) or empty input.
 */
export function generateCausalBlindPredictions(
  blindRunsInput,
  { reference = [], network = null, digitalTwin = null, detectorConfig = DEFAULT_DETECTOR_CONFIG, mode = 'combined' } = {}
) {
  const runsById = new Map()
  if (blindRunsInput instanceof Map) {
    for (const [run, rows] of blindRunsInput.entries()) {
      runsById.set(String(run), rows)
    }
  } else if (Array.isArray(blindRunsInput)) {
    for (const row of blindRunsInput) {
      if (!row || typeof row.run !== 'string' || !row.run.trim()) {
        throw new Error('Blind observation row missing valid opaque run ID')
      }
      if (!runsById.has(row.run)) runsById.set(row.run, [])
      runsById.get(row.run).push(row)
    }
  } else {
    throw new Error('blindRunsInput must be an Array or Map')
  }

  if (!runsById.size) throw new Error('No blind runs provided')

  const predictions = []
  const stepPredictions = []

  for (const [runId, rows] of runsById.entries()) {
    const seenSteps = new Set()
    for (const r of rows) {
      if (seenSteps.has(r.step)) {
        throw new Error(`Duplicate step ${r.step} in blind run ${runId}`)
      }
      seenSteps.add(r.step)
    }
    const { summary, stepPredictions: stepsOut } = extractCausalRunPrediction(rows, {
      reference,
      network,
      digitalTwin,
      detectorConfig,
      mode,
    })
    predictions.push(summary)
    stepPredictions.push(...stepsOut)
  }

  return { predictions, stepPredictions, runCount: predictions.length }
}

const CSV_COLUMNS = [
  'run',
  'predicted_status',
  'predicted_is_leak',
  'predicted_scenario',
  'predicted_zone',
  'predicted_alternative_zone',
  'predicted_junction',
  'candidate_id',
  'junction_ambiguous',
  'first_abnormal_step',
  'first_detection_step',
  'estimated_onset_step',
  'estimated_stop_step_exclusive',
  'estimated_duration_seconds',
  'estimated_loss_litres',
  'estimated_discharge_lps',
  'estimated_cost_inr',
  'affected_junctions',
  'affected_node_count',
  'predicted_failed_sensor',
  'missing_sensor_count',
  'localisation_state',
  'priority_score',
  'recovery_status',
  'data_coverage',
  'classification_reason',
]

function csvEscape(val) {
  if (val === null || val === undefined) return ''
  const str = String(val)
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replaceAll('"', '""')}"`
  }
  return str
}

export function serializePredictionsCsv(predictions) {
  const lines = [CSV_COLUMNS.join(',')]
  for (const row of predictions) {
    lines.push(CSV_COLUMNS.map(col => csvEscape(row[col])).join(','))
  }
  return lines.join('\n') + '\n'
}
