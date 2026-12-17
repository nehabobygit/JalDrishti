import React, { useState } from 'react'
import { ChevronRight, Network, Radio, Waves } from 'lucide-react'
import Panel from '../../ui/Panel'
import { parseNetworkFiles } from './adapter'
import { referenceData } from '../referenceData'
import { digitalTwin, digitalTwinLoadError } from '../digitalTwinBundle'
import './network.css'

export const title = 'Network overview'
export const Icon = Network

export default function Feature({ model, network, select, onNetworkLoaded, ...props }) {
  const [files, setFiles] = useState({})
  const [error, setError] = useState('')
  const [customLoaded, setCustomLoaded] = useState(null)
  const { bwssb } = referenceData

  async function load() {
    try {
      const parsed = parseNetworkFiles({
        nodesText: await files.nodes.text(),
        pipesText: await files.pipes.text(),
        sensorsText: await files.sensors.text(),
      })
      onNetworkLoaded(parsed)
      setCustomLoaded(parsed.counts)
      setError('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not load network files.')
    }
  }

  function resetToDigitalTwin() {
    onNetworkLoaded(null)
    setCustomLoaded(null)
    setError('')
  }

  const macroRows = [
    [
      'BWSSB pipe range (ref.)',
      bwssb.pipeDiameterRangeMm[0] != null && bwssb.pipeDiameterRangeMm[1] != null
        ? `${bwssb.pipeDiameterRangeMm[0]}–${bwssb.pipeDiameterRangeMm[1]} mm`
        : 'Unavailable',
    ],
    [
      'BWSSB domestic share',
      bwssb.domesticShareOfAccountedPct != null
        ? `${bwssb.domesticShareOfAccountedPct.toFixed(2)}%`
        : 'Unavailable',
    ],
    [
      'BWSSB per-capita ref.',
      bwssb.avgPerCapitaLpcd != null ? `${bwssb.avgPerCapitaLpcd} L/day` : 'Unavailable',
    ],
    [
      'City-wide BWSSB NRW',
      bwssb.nrwPct != null && bwssb.unaccountedGapMl != null
        ? `${bwssb.nrwPct.toFixed(2)}% (${bwssb.unaccountedGapMl.toLocaleString()} ML / ${bwssb.totalWaterReceiptsMl?.toLocaleString() ?? '—'} ML)`
        : 'Unavailable',
    ],
  ]

  const twinCounts = digitalTwin?.network?.counts
  const totalBaseDemandLps = digitalTwin?.demandAllocation?.length
    ? digitalTwin.demandAllocation.reduce((sum, row) => sum + (Number.isFinite(row.totalLps) ? row.totalLps : 0), 0)
    : null
  const unmonitoredCount = digitalTwin?.sensorCoverage?.length
    ? digitalTwin.sensorCoverage.filter(r => !r.pressureMeterAtNode).length
    : null
  const activeCounts = customLoaded ?? twinCounts
  const zonesCount = activeCounts?.zones ?? digitalTwin?.network?.zones?.length

  const activeModel = activeCounts
    ? {
        description: customLoaded
          ? 'Custom CSV network loaded on map.'
          : 'Representative Bengaluru hydraulic network with illustrative pipe routes.',
        rows: [
          ...(zonesCount ? [['Supply zones', String(zonesCount)]] : []),
          ['Nodes', String(activeCounts.nodes)],
          ['Pipes', String(activeCounts.pipes)],
          ['Sensors', String(activeCounts.sensors)],
          ['Connected nodes', `${activeCounts.connectedNodes} / ${activeCounts.nodes}`],
          ...(activeCounts.disconnectedNodes.length
            ? [['Disconnected nodes', activeCounts.disconnectedNodes.join(', ')]]
            : []),
          ...(!customLoaded && unmonitoredCount != null
            ? [['Unmonitored junctions', `${unmonitoredCount} of ${digitalTwin.sensorCoverage.length}`]]
            : []),
          ...(!customLoaded && totalBaseDemandLps != null
            ? [['Normal base demand', `${totalBaseDemandLps.toFixed(3)} L/s`]]
            : []),
        ],
        actions: [],
      }
    : {
        description: digitalTwinLoadError
          ? `Digital Twin network unavailable: ${digitalTwinLoadError}`
          : 'Digital Twin network data unavailable.',
        rows: [['Network status', 'Unavailable']],
        actions: [],
      }

  const activeSensors = (customLoaded ? network?.sensors : digitalTwin?.network?.sensors) ?? []

  return (
    <>
      <Panel {...props} id="network" model={activeModel} />
      <details>
        <summary>Information · Historical BWSSB context</summary>
        <p style={{ marginTop: 8 }}>
          City-wide BWSSB reference metrics (Bengaluru operational totals, not Kengeri-only measurements):
        </p>
        {macroRows.map(([key, value]) => (
          <div className="row" key={key}><span>{key}</span><strong>{value}</strong></div>
        ))}
      </details>
      <details>
        <summary>Advanced details · Sensors &amp; CSV import</summary>
        <h4>Sensor locations</h4>
        {activeSensors.length ? activeSensors.map(s => {
          const isFlow = s.kind === 'flow' || s.id === 'Q0' || s.id.endsWith('-Q0')
          return (
            <button className="station" key={s.id} onClick={() => select?.(s)}>
              {isFlow ? <Waves /> : <Radio />}<strong>{s.id}</strong>{s.name}<ChevronRight />
            </button>
          )
        }) : <p>Sensor locations unavailable</p>}
        <div className="network-import">
          <p>Import custom nodes, pipes, and sensors CSV files to override the representative Digital Twin network.</p>
          {['nodes', 'pipes', 'sensors'].map(name => (
            <label key={name}>
              {name}.csv
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={event => {
                  const file = event.target.files?.[0]
                  if (file && file.size > 1_000_000) {
                    setError('Choose files smaller than 1 MB.')
                    return
                  }
                  setFiles(current => ({ ...current, [name]: file || null }))
                  setError('')
                }}
              />
            </label>
          ))}
          <button onClick={load} disabled={!files.nodes || !files.pipes || !files.sensors}>
            Load network on map
          </button>
          {customLoaded && (
            <button type="button" onClick={resetToDigitalTwin} style={{ marginTop: 6 }}>
              Restore Digital Twin network
            </button>
          )}
          {error && <p role="alert">{error}</p>}
          {activeCounts?.disconnectedNodes.length > 0 && (
            <p role="alert">Some nodes are not connected to an inlet through open pipes.</p>
          )}
        </div>
      </details>
    </>
  )
}
