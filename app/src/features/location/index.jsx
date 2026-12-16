import React, { useEffect, useState } from 'react'
import { Locate } from 'lucide-react'
import Panel from '../../ui/Panel'
import { digitalTwin } from '../digitalTwinBundle'

export const title = 'Localisation'
export const Icon = Locate

export default function Feature({ telemetry, analysis, network, select, ...props }) {
  const [saved, setSaved] = useState(null)
  const [revealed, setRevealed] = useState(null)
  const run = telemetry?.sample?.run
  useEffect(() => {
    setSaved(null)
    setRevealed(null)
  }, [run])

  const isSignatureMatched = analysis?.localisationStatus === 'signature_matched'
  const isProvisional = analysis?.localisationStatus === 'provisional'
  const locState = analysis?.localisationState || (analysis?.zone ? 'Probable zone' : 'Unavailable')
  const missingNotice = analysis?.missingChannels?.length
    ? `${analysis.usableSensorCount ?? 'Partial'} usable · Missing: ${analysis.missingChannels.join(', ')}`
    : analysis?.usableSensorCount != null
      ? `${analysis.usableSensorCount} usable channels active`
      : 'All pressure channels active'

  const zoneName = analysis?.zone && digitalTwin?.zones?.[analysis.zone]?.name
    ? `${analysis.zone} (${digitalTwin.zones[analysis.zone].name})`
    : (analysis?.zone || '—')

  const junctionSummary = (() => {
    if (!analysis?.zone || !isSignatureMatched) return 'Zone-level only'
    if (analysis.junctionAmbiguous) {
      return analysis.secondNodeInZone
        ? `Ambiguous (${analysis.candidateNode} vs ${analysis.secondNodeInZone.nodeId})`
        : 'Zone-level inference only'
    }
    return analysis.candidateNode || '—'
  })()

  const distanceSummary = isSignatureMatched && analysis.bestDistance != null
    ? `D=${analysis.bestDistance.toFixed(3)} σ` +
      `${analysis.healthyDistance != null ? ` (H₀=${analysis.healthyDistance.toFixed(3)} σ)` : ''}` +
      `${analysis.dFlow != null || analysis.dPressure != null ? ` · Q:${analysis.dFlow?.toFixed(2) ?? '—'} P:${analysis.dPressure?.toFixed(2) ?? '—'}` : ''}`
    : digitalTwin
      ? 'Standby (active when anomaly detected)'
      : 'Unavailable'

  const marginSummary = analysis?.alternative
    ? analysis.localisationMarginM != null
      ? isSignatureMatched
        ? `ΔD=${analysis.localisationMarginM.toFixed(3)} σ (${((analysis.localisationRelativeMargin ?? 0) * 100).toFixed(1)}% sep)`
        : `Δ ${analysis.localisationMarginM.toFixed(2)} m margin`
      : 'Competing zone'
    : 'Unavailable'

  const liveModel = analysis
    ? {
        description: analysis.localisationReason || (
          analysis.zone
            ? isSignatureMatched
              ? `Matched against WNTR pressure_signatures.csv (Zone ${analysis.zone}). ${
                  saved ? 'Prediction saved.' : 'Save prediction before revealing truth.'
                }`
              : `Provisional localisation from pressure deficits. ${
                  saved ? 'Prediction saved.' : 'Save prediction before revealing truth.'
                }`
            : 'Localisation unavailable — no localized anomaly detected in active window.'
        ),
        rows: [
          ['Uncertainty state', locState],
          [
            'Probable zone · ' + zoneName,
            analysis.zone
              ? `${isSignatureMatched ? (analysis.stepsAggregated?.length > 1 ? `Signature match (${analysis.stepsAggregated.length} steps)` : 'Signature match') : isProvisional ? 'Provisional ranking' : 'Confirmed'}`
              : 'None active',
          ],
          [
            'Alternative · Zone ' + (analysis.alternative || '—'),
            marginSummary,
          ],
          ['Candidate junction', junctionSummary],
          ['Matching distance', distanceSummary],
          ['Sensor availability', missingNotice],
          ['Localisation basis', analysis.localisationReason || 'Pending'],
          ['Prediction', saved ? `Saved (${saved.run} · Zone ${saved.zone})` : 'Not saved'],
          ['Actual event', revealed ? String(revealed.event || 'Revealed') : 'Truth source not connected'],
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

  function savePrediction() {
    if (!analysis?.zone) return
    setSaved({
      run: run || 'current',
      step: telemetry?.sample?.step ?? null,
      zone: analysis.zone,
      candidateNode: analysis.candidateNode ?? null,
      at: new Date().toISOString(),
    })
  }

  async function revealEvent() {
    if (!saved || typeof telemetry?.revealEvent !== 'function') return
    const event = await telemetry.revealEvent(saved)
    if (event) setRevealed(event)
  }

  return (
    <div>
      <Panel id="location" model={liveModel} select={select} />
      {analysis && (
        <div className="location-actions">
          {candidate && <button onClick={() => select?.(candidate)}>View candidate zone</button>}
          <button onClick={savePrediction} disabled={!analysis.zone || Boolean(saved)}>
            Save prediction
          </button>
          <button
            onClick={revealEvent}
            disabled={!saved || typeof telemetry?.revealEvent !== 'function' || Boolean(revealed)}
          >
            {typeof telemetry?.revealEvent !== 'function'
              ? 'Reveal unavailable'
              : revealed
                ? 'Event revealed'
                : 'Reveal actual event'}
          </button>
        </div>
      )}
    </div>
  )
}
