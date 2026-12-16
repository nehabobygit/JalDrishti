import React, { useState } from 'react'
import { Network } from 'lucide-react'
import Panel from '../../ui/Panel'
import { parseNetworkFiles } from './adapter'
import { referenceData } from '../referenceData'
import { digitalTwin, digitalTwinLoadError } from '../digitalTwinBundle'
import './network.css'

export const title = 'Network overview'
export const Icon = Network

export default function Feature({ model, network, onNetworkLoaded, ...props }) {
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
          ? 'Custom Member 2 CSV network loaded on map.'
          : `Modelled citywide WNTR Digital Twin (${digitalTwin.bundle}) · ${zonesCount ?? '—'} Bengaluru supply zones (representative links, not verified underground routes).`,
        rows: [
          ...(zonesCount ? [['Supply zones', String(zonesCount)]] : []),
          ['Nodes', String(activeCounts.nodes)],
          ['Pipes', String(activeCounts.pipes)],
          ['Sensors', String(activeCounts.sensors)],
          ['Connected to inlets', activeCounts.connectedNodes + '/' + activeCounts.nodes],
          ['Disconnected nodes', activeCounts.disconnectedNodes.length ? activeCounts.disconnectedNodes.join(', ') : 'None'],
          ...(!customLoaded && unmonitoredCount != null
            ? [['Unmonitored junctions', `${unmonitoredCount} of ${digitalTwin.sensorCoverage.length}`]]
            : []),
          ...(!customLoaded && totalBaseDemandLps != null
            ? [['Normal base demand', `${totalBaseDemandLps.toFixed(3)} L/s`]]
            : []),
          ...macroRows,
        ],
        actions: [],
      }
    : {
        description: digitalTwinLoadError
          ? `Digital Twin network unavailable: ${digitalTwinLoadError}`
          : 'Digital Twin network data unavailable.',
        rows: [['Network status', 'Unavailable'], ...macroRows],
        actions: [],
      }

  const activeSensors = customLoaded ? network?.sensors : digitalTwin?.network?.sensors

  return (
    <>
      <Panel {...props} id="network" model={activeModel} sensors={activeSensors} />
      <div className="network-import">
        <p>Load Member 2 CSVs to override the bundled Digital Twin network. BWSSB rows are city-wide historical statistics.</p>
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
          <p role="alert">Some nodes are not connected to the Q0 inlet through open pipes.</p>
        )}
      </div>
    </>
  )
}
