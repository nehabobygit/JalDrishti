import React from 'react'
import { FlaskConical } from 'lucide-react'
import Panel from '../../ui/Panel'
import { blindScenarioOptions, scenarioOptions } from '../monitor/telemetry'
import { referenceData } from '../referenceData'
import { digitalTwin } from '../digitalTwinBundle'

export const title = 'Scenario lab'
export const Icon = FlaskConical

export default function Feature({ telemetry, ...props }) {
  const run = telemetry?.sample?.run || 'No run selected'
  const meta = digitalTwin?.scenarioMeta?.get(telemetry?.source)
  const { leakage } = referenceData
  const minRate = leakage.minPhysicalRateLps?.toFixed(4) ?? '—'
  const maxRate = leakage.maxPhysicalRateLps?.toFixed(4) ?? '—'
  const weighted = leakage.weightedMeanPhysicalLps?.toFixed(4) ?? '—'

  const sourceLabel = telemetry?.live
    ? 'Live ESP32 (simulated)'
    : scenarioOptions.find(([id]) => id === telemetry?.source)?.[1] ||
      blindScenarioOptions.find(([id]) => id === telemetry?.source)?.[1] ||
      (telemetry?.source === 'custom' ? 'Imported CSV/serial log' : 'Digital Twin unavailable')

  const modelNow = {
    description: meta
      ? `WNTR scenario: ${meta.scenario}${meta.targetZone ? ` · Zone ${meta.targetZone}` : ''} (${meta.leakBasis}${meta.leakProfile ? ` · ${meta.leakProfile}` : ''}${meta.offlineSensor ? ` · offline ${meta.offlineSensor}` : ''}).`
      : telemetry?.live
        ? 'Live simulated ESP32 MQTT telemetry.'
        : blindScenarioOptions.some(([id]) => id === telemetry?.source)
          ? 'Blind Digital Twin run · scenario label and ground truth remain hidden.'
          : 'Simulated Digital Twin replay run.',
    rows: [
      ['Run', run],
      ['Source', sourceLabel],
      ['Bundle', digitalTwin?.bundle ?? 'Unavailable'],
      [
        'Model scale',
        digitalTwin?.network?.counts
          ? `${digitalTwin.network.counts.zones ?? '—'} zones · ${digitalTwin.network.counts.sensors} sensors`
          : 'Unavailable',
      ],
      ['Step', String(telemetry?.sample?.step ?? '—')],
      ['Samples', String(telemetry?.history.length ?? 0)],
      ...(meta?.nominalLeakLps != null ? [['Nominal leak ref.', `${meta.nominalLeakLps.toFixed(4)} L/s`]] : []),
      ['WNTR physical priors', `${minRate}–${maxRate} L/s (${leakage.physicalCategoryCount} cats)`],
      ['Weighted physical mean', `${weighted} L/s (n=${leakage.physicalMeasuredCases})`],
    ],
    actions: [],
  }

  return (
    <>
      <label>
        Replay scenario
        <select
          value={telemetry?.source || 'unavailable'}
          onChange={e => telemetry?.choose(e.target.value)}
        >
          <option value="live">Live ESP32 (simulated)</option>
          {scenarioOptions.length > 0 && (
            <optgroup label={`Digital Twin · Example runs (${scenarioOptions.length})`}>
              {scenarioOptions.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </optgroup>
          )}
          {blindScenarioOptions.length > 0 && (
            <optgroup label={`Digital Twin · Blind runs (${blindScenarioOptions.length})`}>
              {blindScenarioOptions.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </optgroup>
          )}
          {!scenarioOptions.length && <option value="unavailable">Digital Twin unavailable</option>}
          {telemetry?.hasImport && <option value="custom">Imported CSV/serial log</option>}
        </select>
      </label>
      <p>
        Use the shared playback bar below the map to play, pause, seek, change speed or reset this
        run. Historical SUEZ/BWSSB references come from 4 Bengaluru sub-divisions (commercial
        categories excluded) and are not direct Kengeri measurements.
      </p>
      <Panel {...props} id="scenario" model={modelNow} />
    </>
  )
}
