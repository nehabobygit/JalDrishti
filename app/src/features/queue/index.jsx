import React from 'react'
import { ListOrdered } from 'lucide-react'
import Panel from '../../ui/Panel'
import { digitalTwin } from '../digitalTwinBundle'

export const title = 'Inspection queue'
export const Icon = ListOrdered

export default function Feature({
  analysis,
  network,
  sessionIncidents,
  onClearIncidents,
  select,
  ...props
}) {
  const incidents = Array.isArray(sessionIncidents) && sessionIncidents.length
    ? sessionIncidents
    : analysis?.incidents || []
  const sensors = network?.sensors ?? digitalTwin?.network?.sensors ?? []

  const liveModel = incidents.length
    ? {
        description:
          incidents.some(i => i.zeroImpactDrivenByVolume)
            ? 'Priority = 100 × (0.60 × norm loss + 0.40 × norm impact). 0 affected junctions across cohort; ranked strictly by unexplained volume.'
            : 'Priority = 100 × (0.60 × normalised loss + 0.40 × normalised service impact). Distinct incidents only; deferred if incomplete/ambiguous.',
        rows: incidents.flatMap((incident, index) => {
          const impactsLabel =
            incident.affectedNodes != null
              ? `${incident.affectedNodes} nodes`
              : 'Impact unknown'
          const deferredTag = incident.isDeferred ? ' · Deferred' : ''
          const recTag = incident.status === 'recovered' ? ' · Recovered' : ''
          const costTag = incident.financialImpactInr != null ? ` · ₹${incident.financialImpactInr.toFixed(2)}` : ''
          return [
            [
              `${incident.rank ?? index + 1}. Zone ${incident.zone}${incident.run ? ` (${incident.run})` : ''}${recTag}${deferredTag} · ${incident.lossLitres} L${costTag} · ${impactsLabel}`,
              `${incident.priority.toFixed(1)} pts`,
            ],
            [
              `   Basis (${incident.dataCompleteness ?? 'complete'})`,
              incident.priorityNote || incident.reason || 'Suspected leak inspection',
            ],
          ]
        }),
        actions: [],
      }
    : {
        description:
          'No suspected leakage incidents in the active session. Replay or stream a suspected leak run to populate dynamic rankings.',
        rows: [
          ['Active incidents', '0'],
          ['Scoring formula', '60% water loss + 40% impact'],
          ['Zero / missing impact', 'Handled safely without invented nodes'],
        ],
        actions: [],
      }

  return (
    <>
      <Panel {...props} id="queue" model={liveModel} />
      {incidents.length > 0 && (
        <div className="location-actions">
          {incidents.map(incident => {
            const station =
              sensors.find(item => item.zone === incident.zone && item.kind !== 'flow') ||
              sensors.find(item => item.zone === incident.zone) ||
              sensors.find(item => item.id === 'P' + (incident.zone.charCodeAt(0) - 64))
            return (
              station && (
                <button
                  key={`${incident.run || 'run'}:${incident.zone}`}
                  onClick={() => select?.(station)}
                >
                  View Zone {incident.zone}
                </button>
              )
            )
          })}
          {typeof onClearIncidents === 'function' && (
            <button onClick={onClearIncidents}>Clear queue</button>
          )}
        </div>
      )}
    </>
  )
}
