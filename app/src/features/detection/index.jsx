import React from 'react'
import { ScanLine } from 'lucide-react'
import Panel from '../../ui/Panel'

export const title = 'Leak detection'
export const Icon = ScanLine

function formatSigned(value, unit) {
  if (value == null || !Number.isFinite(value)) return 'Unavailable'
  const sign = value > 0 ? '+' : ''
  return `${sign}${value.toFixed(2)} ${unit}`
}

export default function Feature({ analysis, ...props }) {
  const latest = analysis?.latestResiduals
  const cal = analysis?.calibration
  const persist = analysis?.persistence
  const comp = analysis?.historicalComparison

  const liveModel = analysis
    ? {
        description: `${analysis.status} · ${analysis.reason}`,
        rows: [
          ['Status', analysis.status],
          ['Flow residual (total)', formatSigned(latest?.flowResidualLps, 'L/s')],
          ...(latest?.rankedZones?.[0]?.flowResidualLps != null
            ? [['Top zone flow res.', `Zone ${latest.rankedZones[0].zone} (${formatSigned(latest.rankedZones[0].flowResidualLps, 'L/s')})`]]
            : []),
          [
            'Max pressure deficit',
            latest?.maxDeficitM != null && latest?.rankedZones?.[0]
              ? `${latest.maxDeficitM.toFixed(2)} m (Zone ${latest.rankedZones[0].zone})`
              : 'Unavailable',
          ],
          [
            'Persistence',
            persist?.windowSize
              ? `${persist.localizedInWindow ?? persist.anomalousInWindow ?? 0} of ${persist.windowSize} steps (min ${persist.required})`
              : 'Pending',
          ],
          [
            'Thresholds',
            cal
              ? `≥${cal.flowThresholdLps} L/s · ≥${cal.pressureThresholdM} m (${cal.mode === 'prototype_defaults' ? 'Prototype' : 'Calibrated'})`
              : 'Prototype defaults',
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
