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
  const missingNotice = analysis?.missingChannels?.length
    ? `Missing ${analysis.missingChannels.join(', ')}`
    : 'All pressure channels active'

  const zoneName = analysis?.zone && digitalTwin?.zones?.[analysis.zone]?.name
    ? `${analysis.zone} (${digitalTwin.zones[analysis.zone].name})`
    : (analysis?.zone || '—')

  const liveModel = analysis
    ? {
        description: analysis.zone
          ? isSignatureMatched
            ? `Matched against WNTR pressure_signatures.csv (${analysis.candidateNode ?? 'Zone ' + analysis.zone}). ${
                saved ? 'Prediction saved.' : 'Save prediction before revealing truth.'
              }`
            : `Provisional localisation from pressure deficits (WNTR signatures unavailable for this stream). ${
                saved ? 'Prediction saved.' : 'Save prediction before revealing truth.'
              }`
          : 'Localisation unavailable — no localized anomaly detected in active window.',
        rows: [
          [
            'Best · Zone ' + zoneName,
            analysis.zone
              ? `${isSignatureMatched ? (analysis.candidateNode || 'Signature match') : isProvisional ? 'Provisional' : 'Confirmed'}${
                  analysis.confidence != null ? ` (${analysis.confidence}%)` : ''
                }`
              : 'Unavailable',
          ],
          [
            'Alternative · Zone ' + (analysis.alternative || '—'),
            analysis.alternative
              ? analysis.localisationMarginM != null
                ? isSignatureMatched
                  ? `Margin ${analysis.localisationMarginM.toFixed(2)} σ`
                  : `Δ ${analysis.localisationMarginM.toFixed(2)} m margin`
                : 'Candidate'
              : 'Unavailable',
          ],
          [
            'Hydraulic signatures',
            isSignatureMatched
              ? `${analysis.candidateId} (RMSE ${analysis.signatureRmse?.toFixed(2) ?? '—'} σ)`
              : digitalTwin
                ? 'Standby (active when anomaly detected)'
                : 'Unavailable',
          ],
          ['Sensor coverage', missingNotice],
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
