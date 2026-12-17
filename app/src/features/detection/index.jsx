import React from 'react'
import { ScanLine } from 'lucide-react'
import Panel from '../../ui/Panel'
import { digitalTwin } from '../digitalTwinBundle'

export const title = 'Leak detection'
export const Icon = ScanLine

function formatSigned(value, unit) {
  if (value == null || !Number.isFinite(value)) return 'Unavailable'
  const sign = value > 0 ? '+' : ''
  return `${sign}${value.toFixed(3).replace(/0$/, '')} ${unit}`
}

function formatFlowVal(value, unit = 'L/s') {
  if (value == null || !Number.isFinite(value)) return 'Unavailable'
  return `${value.toFixed(3)} ${unit}`
}

export default function Feature({ analysis, ...props }) {
  const latest = analysis?.latestResiduals
  const cal = analysis?.calibration
  const persist = analysis?.persistence
  const comp = analysis?.historicalComparison
  const stats = analysis?.statisticalEvidence
  const adj = analysis?.baselineAdjustment

  const focusZone = analysis?.zone ?? stats?.focusZone ?? null
  const zoneLabel = focusZone
    ? `Zone ${focusZone}${digitalTwin?.zones?.[focusZone]?.name ? ` (${digitalTwin.zones[focusZone].name})` : ''}`
    : 'None active'

  const flowThresholdVal = stats?.adaptiveFlowThresholdLps ?? cal?.flowThresholdLps
  const pressThresholdVal = stats?.adaptivePressureThresholdM ?? cal?.pressureThresholdM
  const sigmaFlowVal = stats?.robustSigmaFlowLps ?? cal?.robustSigmaFlowLps
  const sigmaPressVal = stats?.robustSigmaPressureM ?? cal?.robustSigmaPressureM

  const observedFlow = stats?.observedFlowLps ?? latest?.observedFlowLps
  const expectedFlow = stats?.expectedFlowLps ?? latest?.expectedFlowLps
  const adjustedExpectedFlow = stats?.adjustedExpectedFlowLps ?? latest?.adjustedExpectedFlowLps
  const showAdjustedFlow =
    adjustedExpectedFlow != null &&
    expectedFlow != null &&
    Math.abs(adjustedExpectedFlow - expectedFlow) > 1e-4

  const cusumLabel = stats
    ? `${stats.cusumValue.toFixed(2)} / ${stats.cusumH} (${
        stats.cusumThresholdCrossing
          ? stats.cusumSustainedCrossing
            ? 'Sustained crossing'
            : 'Single-step crossing'
          : 'In control'
      })`
    : 'Unavailable'

  const recoveryLabel = (() => {
    const rec = analysis?.recoveryStatus ?? stats?.recoveryStatus
    if (!rec || rec === 'none') return 'None'
    if (rec === 'active') return 'Active episode'
    if (rec === 'recovering') return 'Returning toward baseline'
    if (rec === 'recovered') return 'Incident recovered (preserved in history)'
    if (rec === 'recovered_pulse') return 'Transient pulse recovered (baseline reset)'
    return rec
  })()

  const persistenceLabel = persist?.windowSize
    ? `${Math.round((persist.sustainedExcessDurationSec ?? 0) / 60)} min (${
        persist.consecutiveAbnormalCount ?? (persist.localizedInWindow ?? persist.anomalousInWindow ?? 0)
      } consecutive readings)`
    : 'Pending'

  const liveModel = analysis
    ? {
        description: '',
        rows: [
          ['Detection status', analysis.status],
          ['Suspected zone', zoneLabel],
          ['Classification reason', analysis.reason],
          ['Observed flow', formatFlowVal(observedFlow)],
          ['Expected flow', formatFlowVal(expectedFlow)],
          ...(showAdjustedFlow
            ? [['Adjusted expected flow', formatFlowVal(adjustedExpectedFlow)]]
            : []),
          ['Flow residual', formatSigned(stats?.flowResidualLps ?? latest?.flowResidualLps, 'L/s')],
          [
            'Pressure deficit',
            latest?.maxDeficitM != null && latest?.rankedZones?.[0]
              ? `${latest.maxDeficitM.toFixed(2)} m (Zone ${latest.rankedZones[0].zone})`
              : 'Unavailable',
          ],
          [
            'Z-score',
            stats?.standardizedFlowResidual != null
              ? `${stats.standardizedFlowResidual >= 0 ? '+' : ''}${stats.standardizedFlowResidual.toFixed(2)} σ`
              : 'Unavailable',
          ],
          ['CUSUM / threshold', cusumLabel],
          ['Persistence duration', persistenceLabel],
          ['Recovery status', recoveryLabel],
        ],
        actions: [],
      }
    : {
        description: 'Detector output unavailable until telemetry and healthy baseline are connected.',
        rows: [['Detection status', 'Unavailable']],
        actions: [],
      }

  const evidenceSummary = stats
    ? stats.cusumAlarmZones?.length
      ? `Alarm zone(s): ${stats.cusumAlarmZones.join(', ')}`
      : stats.calibrationMode === 'provisional_simulator_noise_assumptions'
        ? 'No threshold crossing · Simulator priors active'
        : 'No statistical anomaly evidence'
    : 'Pending'

  const technicalRows = analysis
    ? [
        [
          'Adaptive thresholds',
          flowThresholdVal != null && pressThresholdVal != null
            ? `Q ≥ ${flowThresholdVal.toFixed(3)} L/s · P ≥ ${pressThresholdVal.toFixed(2)} m`
            : 'Prototype defaults',
        ],
        [
          'Robust SD (flow / press)',
          sigmaFlowVal != null
            ? `${sigmaFlowVal.toFixed(3)} L/s / ${sigmaPressVal != null ? sigmaPressVal.toFixed(3) + ' m' : '—'} (${cal?.mode === 'calibrated_from_healthy_residuals' ? 'Empirical' : cal?.mode === 'provisional_simulator_noise_assumptions' ? 'Provisional' : 'Legacy'})`
            : 'Unavailable (Legacy defaults)',
        ],
        [
          'Rolling residual (mean / SD)',
          stats?.rollingMeanResidualLps != null
            ? `${stats.rollingMeanResidualLps >= 0 ? '+' : ''}${stats.rollingMeanResidualLps.toFixed(3)} / ${(stats.rollingResidualSdLps ?? 0).toFixed(3)} L/s${persist?.positiveResidualPersistence != null ? ` (${Math.round(persist.positiveResidualPersistence * 100)}% pos)` : ''}`
            : 'Unavailable',
        ],
        [
          'Historical leak ref.',
          comp
            ? `${comp.band[0].toUpperCase() + comp.band.slice(1)} category avg (${comp.minPhysicalRateLps.toFixed(3)}–${comp.maxPhysicalRateLps.toFixed(3)} L/s)`
            : 'Shown during active excess flow',
        ],
        ['Missing channels', analysis.missingChannels?.length ? analysis.missingChannels.join(', ') : 'None'],
        ['Statistical evidence', evidenceSummary],
        ['Temporal state', stats?.internalState || analysis.status],
        ...(adj?.applied ? [['Demand scale factor', `×${adj.factor.toFixed(3)}`]] : []),
        ...(stats?.cusumFirstAlarmStep != null ? [['First alarm step', `Step ${stats.cusumFirstAlarmStep}`]] : []),
        ...(stats?.recoveryStep != null ? [['Recovery step', `Step ${stats.recoveryStep}`]] : []),
      ]
    : []

  return (
    <>
      <Panel {...props} id="detection" model={liveModel} />
      {analysis && (
        <details>
          <summary>Technical details</summary>
          {technicalRows.map(([key, value]) => (
            <div className="row" key={key}><span>{key}</span><strong>{value}</strong></div>
          ))}
          {comp && (
            <p style={{ marginTop: 8 }}>
              <strong>{comp.label}:</strong> {comp.note}
            </p>
          )}
        </details>
      )}
    </>
  )
}
