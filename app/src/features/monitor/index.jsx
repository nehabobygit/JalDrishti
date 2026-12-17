import React, { useEffect, useMemo, useState } from 'react'
import { Activity, Download, Radio, Waves, ChevronRight } from 'lucide-react'
import { digitalTwin } from '../digitalTwinBundle'
import { countActiveChannels, displayReading, isCitywideSample, parseReplay, toCSV, values } from './telemetry'
import KnobReadings from './KnobReadings'
import './monitor.css'

const defaultStations = digitalTwin?.network?.sensors ?? []

export const title = 'Sensor trends'
export const Icon = Activity

const colors = ['#00817f', '#086be1', '#8a50ce', '#b96409']

function readableSensorName(station) {
  if (!station) return ''
  if (station.kind === 'flow' || station.id === 'Q0' || station.id.endsWith('-Q0') || station.legacyId === 'Q0') {
    return 'Inlet Flow'
  }
  const suffix = (station.legacyId || station.id.split('-').at(-1) || '').toUpperCase()
  const match = suffix.match(/^P(\d+)$/)
  if (match) return `Pressure Sensor ${match[1]}`
  return station.name || station.id
}

function Trend({ label, unit, series, stationList, history, reference }) {
  const stationIds = stationList.map(s => s.id)
  const points = history.map(r => values(r, stationIds))
  const referenceByStep = new Map(reference.map(row => [row.step, values(row, stationIds)]))
  if (reference.length && !isCitywideSample(history[0])) {
    for (const {step} of history) {
      if (!referenceByStep.has(step)) referenceByStep.set(step, values(reference[step % reference.length], stationIds))
    }
  }
  const visible = [
    ...points.flatMap(row => series.map(i => row[i])),
    ...history.flatMap(row => {
      const expected = referenceByStep.get(row.step)
      return expected ? series.map(i => expected[i]) : []
    }),
  ].filter(Number.isFinite)
  const lo = Math.floor(Math.min(...visible) - 0.5)
  const hi = Math.ceil(Math.max(...visible) + 0.5)
  const first = history[0]?.step, last = history.at(-1)?.step
  const timed = isCitywideSample(history[0])
  const axis = step => timed ? step * 5 + ' min' : 'Step ' + step
  const x = j => 30 + 218 * (history[j].step - first) / (last - first || 1)
  const y = v => 8 + 54 * (hi - v) / (hi - lo)
  return <div className="jd-trend">
    <div><strong>{label}</strong><span>{unit}</span></div>
    {!visible.length ? <div className="jd-no-data">No readings</div> :
      <svg viewBox="0 0 254 78" role="img" aria-label={label + ' in ' + unit + ' from ' + axis(first) + ' to ' + axis(last)}>
        {[hi, (hi + lo) / 2, lo].map(v => <g key={v}>
          <text y={y(v) + 3} x="0">{v}</text>
          <path d={'M30 ' + y(v) + 'h220'} stroke="#dce7ef" strokeDasharray="3 3" />
        </g>)}
        {series.map(i => <g key={i} fill={colors[i]}>
          {history.map((row, j) => {
            const expected = referenceByStep.get(row.step)?.[i]
            const previous = j ? referenceByStep.get(history[j - 1].step)?.[i] : null
            const join = Number.isFinite(expected) && Number.isFinite(previous) &&
              row.step === history[j - 1].step + 1
            return join ? <line key={'reference-' + row.step} x1={x(j-1)} y1={y(previous)}
              x2={x(j)} y2={y(expected)} stroke="#7b8998" strokeWidth="1.5"
              strokeDasharray="4 3"/> : null
          })}
          {points.map((row, j) => {
            const v = row[i]
            if (v == null) return null
            const join = j && points[j - 1][i] != null && history[j].step === history[j - 1].step + 1
            return <g key={history[j].step}>
              {Boolean(join) && <line x1={x(j-1)} y1={y(points[j-1][i])} x2={x(j)} y2={y(v)} stroke={colors[i]} strokeWidth="2"/>}
              <circle cx={x(j)} cy={y(v)} r={j === points.length - 1 ? 3 : 1.6}>
                <title>{(stationList[i]?.id ?? 'S' + i) + ' · Step ' + history[j].step + ' · ' + displayReading(v, stationList[i]?.unit || i)}</title>
              </circle>
            </g>
          })}
        </g>)}
        <text x="30" y="76">{axis(first)}</text>
        <text x="250" y="76" textAnchor="end">{axis(last)}</text>
      </svg>}
    {history.length>0&&<div className="jd-chart-key">
      {series.map(i=>stationList[i] ? <span key={i} title={stationList[i].id}><i style={{background:colors[i]}}/>{readableSensorName(stationList[i])}</span> : null)}
      {history.some(row => series.some(i => Number.isFinite(referenceByStep.get(row.step)?.[i]))) && <span><i className="jd-reference-key"/>Healthy reference</span>}
    </div>}
  </div>
}

function LogTools({ feed }) {
  const [text, edit] = useState('')
  const [error, warn] = useState('')
  function load(input) {
    try {
      feed.choose('custom', parseReplay(input))
      warn('')
      edit('')
    } catch (e) { warn(e.message) }
  }
  return <details className="jd-log">
    <summary>Import or save readings</summary>
    <p>Replay one run locally. Paste Serial Monitor JSON lines or open a CSV file. Importing switches off live listening.</p>
    <textarea aria-label="Serial readings" placeholder="Paste JSON lines here" value={text} onChange={e => edit(e.target.value)} />
    <button disabled={!text.trim()} onClick={() => load(text)}>Load replay</button>
    <input type="file" aria-label="Open sensor log" accept=".txt,.log,.csv,.jsonl,.ndjson" onChange={async e => {
      const file = e.target.files[0]
      if (!file) return
      e.target.value = ''
      if (file.size > 1_000_000) return warn('Choose a log smaller than 1 MB.')
      try { load(await file.text()) } catch { warn('Could not read this file.') }
    }}/>
    <label className="jd-reference-upload">
      Healthy reference CSV/JSONL ({feed.hasCustomReference ? 'Custom active' : 'Built-in active'})
      <input type="file" aria-label="Open healthy reference readings" accept=".txt,.log,.csv,.jsonl,.ndjson" onChange={async e => {
        const file=e.target.files[0]
        if(!file)return
        e.target.value=''
        if(file.size>1_000_000)return warn('Choose a reference log smaller than 1 MB.')
        try {
          feed.chooseReference(parseReplay(await file.text()))
          warn('')
        } catch(error) { warn(error.message) }
      }}/>
    </label>
    {feed.hasCustomReference && (
      <button type="button" onClick={() => feed.chooseReference(null)}>
        Reset to built-in healthy reference
      </button>
    )}
    {error && <p role="alert">{error}</p>}
    {!!feed.history.length && <a download="jaldrishti-readings.csv" href={'data:text/csv;charset=utf-8,' + encodeURIComponent(toCSV(feed.history))}>
      <Download/>Save visible samples as CSV
    </a>}
  </details>
}

export default function Monitor({ telemetry: feed, network, select }) {
  const { live, history, reference, status, sample, lastSeen } = feed
  const allStations = network?.sensors ?? defaultStations
  const citywide = isCitywideSample(sample ?? history.at(-1))
  const zoneIds = useMemo(
    () => [...new Set(allStations.map(s => s.zone).filter(Boolean))],
    [allStations]
  )
  const scenarioTargetZone = digitalTwin?.scenarioMeta?.get(feed.source)?.targetZone
  const [selectedZone, setSelectedZone] = useState(() =>
    scenarioTargetZone && scenarioTargetZone !== 'citywide' && zoneIds.includes(scenarioTargetZone)
      ? scenarioTargetZone
      : (zoneIds[0] || 'CTR')
  )
  useEffect(() => {
    if (scenarioTargetZone && scenarioTargetZone !== 'citywide' && zoneIds.includes(scenarioTargetZone)) {
      setSelectedZone(scenarioTargetZone)
    }
  }, [feed.source, scenarioTargetZone, zoneIds])
  const activeZone = zoneIds.includes(selectedZone) ? selectedZone : (zoneIds[0] || '')

  const visibleStations = useMemo(() => {
    if (!citywide) {
      if (allStations.length === 4 && allStations.every((s,i)=>s.id===['Q0','P1','P2','P3'][i])) return allStations
      return [
        { id: 'Q0', name: 'Inlet', unit: 'L/s' },
        { id: 'P1', name: 'Pressure P1', unit: 'm' },
        { id: 'P2', name: 'Pressure P2', unit: 'm' },
        { id: 'P3', name: 'Pressure P3', unit: 'm' },
      ]
    }
    const zoneSensors = allStations.filter(s => s.zone === activeZone)
    return zoneSensors.length ? zoneSensors : allStations.slice(0, 4)
  }, [citywide, allStations, activeZone])

  const stationIds = visibleStations.map(s => s.id)
  const stationValues = values(sample, stationIds)
  const flowSeries = visibleStations.map((s, i) => (s.kind === 'flow' || s.id === 'Q0' || s.id.endsWith('-Q0') ? i : -1)).filter(i => i >= 0)
  const pressureSeries = visibleStations.map((s, i) => (s.kind === 'flow' || s.id === 'Q0' || s.id.endsWith('-Q0') ? -1 : i)).filter(i => i >= 0)
  const channelCounts = countActiveChannels(sample, allStations)

  const first = history[0], last = history.at(-1)
  const gaps = last && last.step - first.step + 1 - history.length
  return <div className="jd-monitor">
    <div className="jd-feed" data-mode={live ? sample ? 'live' : 'wait' : 'replay'} role="status">
      <span>{live ? 'ESP32 (simulated) · ' + status : feed.source === 'espDemo' ? 'ESP32 demo · Local replay' : feed.source === 'custom' ? 'Imported log' : 'Digital Twin'}{!live && feed.playing ? ' · Playing' : ''}</span>
      <span>{sample ? `Step ${sample.step} (${channelCounts.active}/${channelCounts.total})` : ''}</span>
    </div>
    {citywide && zoneIds.length > 1 && (
      <label className="jd-zone-select">
        Monitor zone
        <select aria-label="Monitor zone" value={activeZone} onChange={e => setSelectedZone(e.target.value)}>
          {zoneIds.map(id => (
            <option key={id} value={id}>
              Zone {id}{digitalTwin?.zones?.[id]?.name ? ` · ${digitalTwin.zones[id].name}` : ''}
            </option>
          ))}
        </select>
      </label>
    )}
    {live && !sample && <p>{lastSeen ? 'Last sample at ' + new Date(lastSeen).toLocaleTimeString() + '. Charts show history.' : 'Run the JalDrishti sketch in Velxio or select a replay below.'}</p>}
    {!citywide && !visibleStations.some(s=>s.at)
      ? <KnobReadings {...{sample,reference,colors,live,source:feed.source}}/>
      : <div className="jd-readings">
      {visibleStations.map((station, i) => <button key={station.id} disabled={!station.at} title={station.at ? `${station.id} · ${station.name} (click to locate)` : `${station.id} · No assigned location`} onClick={() => select(station)}>
        {flowSeries.includes(i) ? <Waves color={colors[i % colors.length]} /> : <Radio color={colors[i % colors.length]} />}
        <span>{readableSensorName(station)}</span>
        <b>{sample ? displayReading(stationValues[i], station.unit || i) : '—'}</b>
        {station.at && <ChevronRight />}
      </button>)}
    </div>}
    <Trend label="Inlet flow" unit="L/s" series={flowSeries} stationList={visibleStations} history={history} reference={reference}/>
    <Trend label="Pressure head" unit="m" series={pressureSeries} stationList={visibleStations} history={history} reference={reference}/>
    {last && <div className="jd-range"><span>Steps {first.step}–{last.step}</span>
      <span>{gaps ? gaps + ' missed' : history.length + (history.length === 1 ? ' sample' : ' samples')}</span>
    </div>}
    {live && <small>Public MQTT · Simulated data only</small>}
    {citywide && visibleStations.length > 0 && (
      <details className="jd-log">
        <summary>Sensor IDs (Zone {activeZone})</summary>
        {visibleStations.map(s => (
          <div className="row" key={s.id}>
            <span>{readableSensorName(s)}</span>
            <strong>{s.id}</strong>
          </div>
        ))}
      </details>
    )}
    <LogTools feed={feed} />
  </div>
}
