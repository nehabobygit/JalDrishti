import React, { useCallback, useEffect, useState } from 'react'
import { ListOrdered } from 'lucide-react'
import Panel from '../../ui/Panel'
import { digitalTwin } from '../digitalTwinBundle'
import {
  fetchIncidentHistory,
  isBackendEnabled,
  updateIncidentRepairStatus,
} from '../../services/backendApi'

export const title = 'Inspection queue'
export const Icon = ListOrdered

const REPAIR_STATUS_OPTIONS = ['Pending', 'Under Inspection', 'Resolved']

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

  const backendEnabled = isBackendEnabled()
  const [historyRows, setHistoryRows] = useState([])
  const [historyStatus, setHistoryStatus] = useState('idle')
  const [historyError, setHistoryError] = useState('')
  const [updatingId, setUpdatingId] = useState(null)

  const loadHistory = useCallback(async () => {
    if (!backendEnabled) return
    setHistoryStatus('loading')
    const res = await fetchIncidentHistory()
    if (res.ok && Array.isArray(res.data?.queue)) {
      setHistoryRows(res.data.queue)
      setHistoryStatus('ready')
      setHistoryError('')
    } else if (res.offline) {
      setHistoryStatus('offline')
      setHistoryError('Backend offline — active session queue continues locally.')
    } else {
      setHistoryStatus('error')
      setHistoryError(res.error || 'Could not load saved incident history.')
    }
  }, [backendEnabled])

  useEffect(() => {
    if (!backendEnabled) return
    void loadHistory()
  }, [backendEnabled, loadHistory, incidents.length, analysis?.lossLitres])

  async function handleRepairChange(incidentId, nextStatus) {
    setUpdatingId(incidentId)
    const res = await updateIncidentRepairStatus(incidentId, nextStatus)
    setUpdatingId(null)
    if (res.ok && res.data?.incident) {
      setHistoryRows(prev =>
        prev.map(row =>
          row.incident_id === incidentId
            ? { ...row, repair_status: res.data.incident.repair_status }
            : row
        )
      )
      setHistoryError('')
    } else if (res.offline) {
      setHistoryError('Backend offline — could not save repair status change.')
    } else if (res.error) {
      setHistoryError(res.error)
    }
  }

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
      {backendEnabled && (
        <details>
          <summary>Incident History (Saved in SQLite · {historyRows.length})</summary>
          <p style={{ marginTop: 8 }}>
            Persisted historical incidents stored in local SQLite (separate from active session replay).
          </p>
          {historyError && <p role="status">{historyError}</p>}
          {historyStatus !== 'offline' && (
            <button type="button" onClick={loadHistory} style={{ marginBottom: 8 }}>
              Refresh history
            </button>
          )}
          {historyRows.length === 0 ? (
            <p>No saved incidents recorded yet.</p>
          ) : (
            historyRows.map(row => {
              const sourceTag = row.source === 'live_esp32' ? 'Live ESP32' : 'Simulation'
              return (
                <div className="row" key={row.incident_id} style={{ alignItems: 'center', gap: 8 }}>
                  <span>
                    Zone {row.zone_id} · {sourceTag}
                    {row.estimated_loss != null ? ` · ${row.estimated_loss} L` : ''}
                    {row.estimated_cost != null ? ` · ₹${Number(row.estimated_cost).toFixed(2)}` : ''}
                    {` · ${Number(row.priority_score ?? 0).toFixed(1)} pts`}
                  </span>
                  <select
                    aria-label={`Repair status for Zone ${row.zone_id} incident ${row.incident_id}`}
                    value={row.repair_status || 'Pending'}
                    disabled={updatingId === row.incident_id}
                    onChange={e => handleRepairChange(row.incident_id, e.target.value)}
                  >
                    {REPAIR_STATUS_OPTIONS.map(opt => (
                      <option key={opt} value={opt}>{opt}</option>
                    ))}
                  </select>
                </div>
              )
            })
          )}
        </details>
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
