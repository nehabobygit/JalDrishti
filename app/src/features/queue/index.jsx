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
        description: 'Active suspected leaks ranked by estimated water loss and service pressure impact.',
        rows: incidents.map((incident, index) => {
          const zName = digitalTwin?.zones?.[incident.zone]?.name
          const zoneLabel = zName ? `Zone ${incident.zone} · ${zName}` : `Zone ${incident.zone}`
          const impactsLabel =
            incident.affectedNodes == null
              ? 'Impact unknown'
              : incident.affectedNodes === 0
                ? '0 junctions below threshold'
                : `${incident.affectedNodes} junction${incident.affectedNodes === 1 ? '' : 's'} below threshold`
          const costTag = incident.financialImpactInr != null ? ` · ₹${incident.financialImpactInr.toFixed(2)}` : ''
          const statusTag = incident.status === 'recovered' ? ' (Recovered)' : ''
          return [
            `#${incident.rank ?? index + 1} ${zoneLabel}${statusTag} — ${incident.lossLitres} L${costTag} · ${impactsLabel}`,
            `${incident.priority.toFixed(1)} pts`,
          ]
        }),
        actions: [],
      }
    : {
        description:
          'No suspected leakage incidents in the active session. Replay or stream a suspected leak run to populate rankings.',
        rows: [['Active incidents', '0']],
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
      <details>
        <summary>How priority score is calculated</summary>
        <p style={{ marginTop: 8 }}>
          Priority = 100 × (0.60 × normalised water loss + 0.40 × normalised service impact). When only one incident is active or zero junctions fall below 12 m across all incidents, the water-loss term drives the score without inventing affected nodes.
        </p>
        {incidents.map((incident, index) => (
          <div className="row" key={`basis-${incident.run || index}-${incident.zone}`}>
            <span>#{incident.rank ?? index + 1} Zone {incident.zone}</span>
            <strong>{incident.priorityNote || incident.reason || 'Suspected leak inspection'}</strong>
          </div>
        ))}
      </details>
    </>
  )
}
