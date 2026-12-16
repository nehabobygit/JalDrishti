import React, { useState } from 'react'
import { Activity, Download, Radio, Waves, ChevronRight } from 'lucide-react'
import { digitalTwin } from '../digitalTwinBundle'
import { displayReading, parseReplay, toCSV, values } from './telemetry'
import './monitor.css'

const stations = digitalTwin?.network?.sensors ?? []

export const title = 'Sensor trends'
export const Icon = Activity

const colors = ['#00817f', '#086be1', '#8a50ce', '#b96409']

function Trend({ label, unit, series, history, reference }) {
  const points = history.map(values)
  const referenceByStep = new Map(reference.map(row => [row.step, values(row)]))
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
  const x = j => 30 + 218 * (history[j].step - first) / (last - first || 1)
  const y = v => 8 + 54 * (hi - v) / (hi - lo)
  return <div className="jd-trend">
    <div><strong>{label}</strong><span>{unit}</span></div>
    {!visible.length ? <div className="jd-no-data">No readings</div> :
      <svg viewBox="0 0 254 78" role="img" aria-label={label + ' in ' + unit + ' from supply minute ' + first * 5 + ' to ' + last * 5}>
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
                <title>{(stations[i]?.id ?? 'S' + i) + ' · Step ' + history[j].step + ' · ' + displayReading(v, i)}</title>
              </circle>
            </g>
          })}
        </g>)}
        <text x="30" y="76">{first * 5} min</text>
        <text x="250" y="76" textAnchor="end">{last * 5} min</text>
      </svg>}
    {history.length>0&&<div className="jd-chart-key">
      {series.map(i=>stations[i] ? <span key={i}><i style={{background:colors[i]}}/>{stations[i].id}</span> : null)}
      {reference.length>0&&<span><i className="jd-reference-key"/>Healthy reference</span>}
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

export default function Monitor({ telemetry: feed, select }) {
  const { live, history, reference, status, sample, lastSeen } = feed
  const first = history[0], last = history.at(-1)
  const gaps = last && last.step - first.step + 1 - history.length
  return <div className="jd-monitor">
    <div className="jd-feed" data-mode={live ? sample ? 'live' : 'wait' : 'replay'} role="status">
      <span>{live ? 'ESP32 (simulated)' : 'Digital Twin'} · {status}</span>
      <span>{sample && 'Step ' + sample.step}</span>
    </div>
    {live && !sample && <p>{lastSeen ? 'Last sample at ' + new Date(lastSeen).toLocaleTimeString() + '. Charts show history.' : 'Run the JalDrishti sketch in Velxio or select a replay below.'}</p>}
    <div className="jd-readings">
      {stations.map((station, i) => <button key={station.id} title={'Locate ' + station.name} onClick={() => select(station)}>
        {i ? <Radio color={colors[i]} /> : <Waves color={colors[i]} />}
        <strong>{station.id}</strong>{station.name}
        <b>{sample ? displayReading(values(sample)[i], i) : '—'}</b>
        <ChevronRight />
      </button>)}
    </div>
    <Trend label="Inlet flow" unit="L/s" series={[0]} history={history} reference={reference}/>
    <Trend label="Pressure head" unit="m" series={[1,2,3]} history={history} reference={reference}/>
    {last && <div className="jd-range"><span>Steps {first.step}–{last.step}</span>
      <span>{gaps ? gaps + ' missed' : history.length + (history.length === 1 ? ' sample' : ' samples')}</span>
    </div>}
    {live && <small>Public MQTT · Simulated data only</small>}
    <LogTools feed={feed} />
  </div>
}
