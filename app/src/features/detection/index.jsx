import React from 'react'
import { ScanLine } from 'lucide-react'
import Panel from '../../ui/Panel'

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

  const zonePrefix = stats?.focusZone ? `Zone ${stats.focusZone} · ` : ''
  const flowThresholdVal = stats?.adaptiveFlowThresholdLps ?? cal?.flowThresholdLps
  const pressThresholdVal = stats?.adaptivePressureThresholdM ?? cal?.pressureThresholdM
  const sigmaFlowVal = stats?.robustSigmaFlowLps ?? cal?.robustSigmaFlowLps
  const sigmaPressVal = stats?.robustSigmaPressureM ?? cal?.robustSigmaPressureM

  const cusumLabel = stats
    ? `${zonePrefix}${stats.cusumValue.toFixed(2)} / ${stats.cusumH} (${
        stats.cusumThresholdCrossing
          ? stats.cusumSustainedCrossing
            ? 'Sustained crossing'
            : 'Single-step crossing'
          : 'In control'
      })`
    : 'Unavailable'

  const evidenceSummary = stats
    ? stats.cusumAlarmZones?.length
      ? `Alarm zone(s): ${stats.cusumAlarmZones.join(', ')} (first step ${stats.cusumFirstAlarmStep ?? '—'})`
      : stats.calibrationMode === 'provisional_simulator_noise_assumptions'
        ? 'No threshold crossing · Simulator priors active'
        : 'No statistical anomaly evidence'
    : 'Pending'

  const recoveryLabel = (() => {
    const rec = analysis?.recoveryStatus ?? stats?.recoveryStatus
    if (!rec || rec === 'none') return 'None'
    if (rec === 'active') return 'Active episode'
    if (rec === 'recovering') return 'Returning toward baseline'
    if (rec === 'recovered') {
      return stats?.recoveryStep != null
        ? `Incident recovered (step ${stats.recoveryStep})`
        : 'Incident recovered (preserved in history)'
    }
    if (rec === 'recovered_pulse') return 'Transient pulse recovered (baseline reset)'
    return rec
  })()

  const liveModel = analysis
    ? {
        description: `${analysis.status} · ${analysis.reason}`,
        rows: [
          ['Status', analysis.status],
          ['Classification reason', analysis.reason],
          [
            'Temporal state',
            stats?.internalState
              ? `${zonePrefix}${stats.internalState}`
              : analysis.status,
          ],
          ['Recovery status', recoveryLabel],
          ['Observed flow', formatFlowVal(stats?.observedFlowLps ?? latest?.observedFlowLps)],
          ['Expected flow', formatFlowVal(stats?.expectedFlowLps ?? latest?.expectedFlowLps)],
          [
            'Adjusted expected flow',
            adj?.applied
              ? `${formatFlowVal(stats?.adjustedExpectedFlowLps ?? latest?.adjustedExpectedFlowLps)} (×${adj.factor.toFixed(3)})`
              : `${formatFlowVal(stats?.adjustedExpectedFlowLps ?? latest?.adjustedExpectedFlowLps)} (Unadjusted)`,
          ],
          [
            `${zonePrefix}Flow residual`,
            formatSigned(stats?.flowResidualLps ?? latest?.flowResidualLps, 'L/s'),
          ],
          [
            'Max pressure deficit',
            latest?.maxDeficitM != null && latest?.rankedZones?.[0]
              ? `${latest.maxDeficitM.toFixed(2)} m (Zone ${latest.rankedZones[0].zone})`
              : 'Unavailable',
          ],
          [
            'Standardized residual (Z)',
            stats?.standardizedFlowResidual != null
              ? `${stats.standardizedFlowResidual >= 0 ? '+' : ''}${stats.standardizedFlowResidual.toFixed(2)} σ`
              : 'Unavailable',
          ],
          ['Upper CUSUM (C)', cusumLabel],
          ['Statistical evidence', evidenceSummary],
          [
            'Adaptive thresholds',
            flowThresholdVal != null && pressThresholdVal != null
              ? `Q ≥ ${flowThresholdVal.toFixed(3)} L/s · P ≥ ${pressThresholdVal.toFixed(2)} m`
              : 'Prototype defaults',
          ],
          [
            'Robust σ (flow / press)',
            sigmaFlowVal != null
              ? `${sigmaFlowVal.toFixed(3)} L/s / ${sigmaPressVal != null ? sigmaPressVal.toFixed(3) + ' m' : '—'} (${cal?.mode === 'calibrated_from_healthy_residuals' ? 'Empirical' : cal?.mode === 'provisional_simulator_noise_assumptions' ? 'Provisional' : 'Legacy'})`
              : 'Unavailable (Legacy defaults)',
          ],
          [
            'Persistence',
            persist?.windowSize
              ? `${persist.consecutiveAbnormalCount ?? (persist.localizedInWindow ?? persist.anomalousInWindow ?? 0)} consecutive · ${Math.round((persist.sustainedExcessDurationSec ?? 0) / 60)} min (${persist.positiveResidualPersistence != null ? Math.round(persist.positiveResidualPersistence * 100) + '% pos' : `${persist.localizedInWindow ?? persist.anomalousInWindow ?? 0}/${persist.windowSize}`})`
              : 'Pending',
          ],
          [
            'Rolling residual (mean / SD)',
            stats?.rollingMeanResidualLps != null
              ? `${stats.rollingMeanResidualLps >= 0 ? '+' : ''}${stats.rollingMeanResidualLps.toFixed(3)} / ${(stats.rollingResidualSdLps ?? 0).toFixed(3)} L/s`
              : 'Unavailable',
          ],
          [
            'Historical leak ref.',
            comp
              ? `${comp.band[0].toUpperCase() + comp.band.slice(1)} category avg (${comp.minPhysicalRateLps.toFixed(3)}–${comp.maxPhysicalRateLps.toFixed(3)} L/s)`
              : 'Shown during active excess flow',
          ],
          [
            'Missing channels',
            analysis.missingChannels?.length ? analysis.missingChannels.join(', ') : 'None',
          ],
        ],
        actions: [],
      }
    : {
        description: 'Detector output unavailable until telemetry and healthy baseline are connected.',
        rows: [['Status', 'Unavailable']],
        actions: [],
      }

  return (
    <>
      <Panel {...props} id="detection" model={liveModel} />
      {comp && (
        <p style={{ marginTop: 8 }}>
          <strong>{comp.label}:</strong> {comp.note}
        </p>
      )}
    </>
  )
}
