import React from 'react'
import { Locate } from 'lucide-react'
import Panel from '../../ui/Panel'
import { digitalTwin } from '../digitalTwinBundle'

export const title = 'Localisation'
export const Icon = Locate

export default function Feature({ analysis, network, select, ...props }) {
  const isSignatureMatched = analysis?.localisationStatus === 'signature_matched'
  const isProvisional = analysis?.localisationStatus === 'provisional'
  const locState = analysis?.localisationState || (analysis?.zone ? 'Probable zone' : 'Unavailable')
  const missingNotice = analysis?.missingChannels?.length
    ? `${analysis.usableSensorCount ?? 'Partial'} usable · Missing: ${analysis.missingChannels.join(', ')}`
    : analysis?.usableSensorCount != null
      ? `${analysis.usableSensorCount} active sensors`
      : 'All pressure channels active'

  const zoneName = analysis?.zone
    ? digitalTwin?.zones?.[analysis.zone]?.name
      ? `Zone ${analysis.zone} (${digitalTwin.zones[analysis.zone].name})`
      : `Zone ${analysis.zone}`
    : 'None active'

  const altZoneName = analysis?.alternative
    ? digitalTwin?.zones?.[analysis.alternative]?.name
      ? `Zone ${analysis.alternative} (${digitalTwin.zones[analysis.alternative].name})`
      : `Zone ${analysis.alternative}`
    : 'Unavailable'

  const junctionSummary = (() => {
    if (!analysis?.zone || !isSignatureMatched) return 'Zone-level only'
    if (analysis.junctionAmbiguous) {
      return analysis.secondNodeInZone
        ? `Ambiguous (${analysis.candidateNode} vs ${analysis.secondNodeInZone.nodeId})`
        : 'Zone-level inference only'
    }
    return analysis.candidateNode || 'Unavailable'
  })()

  const separationSummary = analysis?.alternative
    ? analysis.localisationMarginM != null
      ? isSignatureMatched
        ? `${((analysis.localisationRelativeMargin ?? 0) * 100).toFixed(1)}% distance margin`
        : `${analysis.localisationMarginM.toFixed(2)} m pressure margin`
      : 'Competing zone'
    : 'Unavailable'

  const distanceSummary = isSignatureMatched && analysis.bestDistance != null
    ? `D=${analysis.bestDistance.toFixed(3)} σ` +
      `${analysis.healthyDistance != null ? ` (H₀=${analysis.healthyDistance.toFixed(3)} σ)` : ''}` +
      `${analysis.dFlow != null || analysis.dPressure != null ? ` · Q:${analysis.dFlow?.toFixed(2) ?? '—'} P:${analysis.dPressure?.toFixed(2) ?? '—'}` : ''}`
    : digitalTwin
      ? 'Standby (active when anomaly detected)'
      : 'Unavailable'

  const liveModel = analysis
    ? {
        description: analysis.zone
          ? isSignatureMatched
            ? 'Hydraulic signature fit across active flow and pressure sensors.'
            : isProvisional
              ? 'Provisional ranking from available pressure deficits.'
              : 'Zone-level anomaly attribution.'
          : 'No localized anomaly in the active window.',
        rows: [
          ['Probable zone', zoneName],
          ['Candidate junction', junctionSummary],
          ['Alternative zone', altZoneName],
          ['Signature separation', separationSummary],
          ['Uncertainty state', locState],
          ['Available sensors', missingNotice],
        ],
        actions: [],
      }
    : {
        description: 'Localisation unavailable until telemetry and healthy baseline are connected.',
        rows: [['Status', 'Unavailable']],
        actions: [],
      }

  const sensors = network?.sensors ?? digitalTwin?.network?.sensors ?? []
  const candidate =
    analysis?.zone &&
    (sensors.find(item => item.zone === analysis.zone && item.kind !== 'flow') ||
      sensors.find(item => item.zone === analysis.zone) ||
      sensors.find(item => item.id === 'P' + (analysis.zone.charCodeAt(0) - 64)))

  return (
    <div>
      <Panel {...props} id="location" model={liveModel} select={select} />
      {analysis && candidate && (
        <div className="location-actions" style={{ gridTemplateColumns: '1fr' }}>
          <button onClick={() => select?.(candidate)}>View candidate zone</button>
        </div>
      )}
      {analysis && (
        <details>
          <summary>Technical details</summary>
          <div className="row"><span>Matching distance</span><strong>{distanceSummary}</strong></div>
          {analysis.stepsAggregated?.length > 0 && (
            <div className="row"><span>Aggregated steps</span><strong>{analysis.stepsAggregated.length}</strong></div>
          )}
          <div className="row"><span>Basis</span><strong>{analysis.localisationReason || 'Pending'}</strong></div>
          <p style={{ marginTop: 8 }}>
            Signature separation compares standardised hydraulic distance margins between competing zones; it is not a calibrated probability or accuracy score.
          </p>
        </details>
      )}
    </div>
  )
}
