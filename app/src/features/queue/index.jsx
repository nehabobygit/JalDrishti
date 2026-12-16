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
          'Dynamic priority = 100 × (0.6 × normalised water loss + 0.4 × normalised network impact). Distinct incidents only.',
        rows: incidents.map((incident, index) => [
          `${index + 1}. Zone ${incident.zone}${incident.run ? ` (${incident.run})` : ''}${incident.status === 'recovered' ? ' · Recovered' : ''} · ${incident.lossLitres} L · ${
            incident.affectedNodes != null ? `${incident.affectedNodes} nodes` : 'Impact unavailable'
          }`,
          `${incident.priority.toFixed(1)} pts`,
        ]),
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
