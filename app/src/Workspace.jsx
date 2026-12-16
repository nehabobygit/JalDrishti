import React, { useEffect, useRef, useState } from 'react'
import { Radio, Waves, MapPin, ChevronLeft, PanelLeft, Play, Pause, RotateCcw, X, Info, Database, Menu, ArrowLeft, Activity } from 'lucide-react'
import Map from './map/Map'
import { useTelemetry } from './features/monitor/useTelemetry'
import { channels, values, displayReading, scenarioOptions } from './features/monitor/telemetry'
import { normalizeAnalysis } from './features/analysis'
import Brand from './ui/Brand'
import { features } from './featureRegistry'

export default function Workspace({ featureId }) {
  const api = useRef()
  const telemetry = useTelemetry(featureId === 'monitor')
  const analysis = normalizeAnalysis(telemetry.analysis)
  const [network,setNetwork] = useState(null)
  const current = telemetry.sample && Object.fromEntries(channels.map((id, i) => [id, displayReading(values(telemetry.sample)[i], i)]))
  const [wide, expand] = useState(Boolean(featureId) || innerWidth > 800)
  const [point, pick] = useState()
  const [help, show] = useState(false)
  const [nav, toggle] = useState(false)
  const active = features.find(item => item.id === featureId) || features[0]
  const { default: Feature, title } = active

  useEffect(() => {
    if (featureId) expand(true)
    toggle(false)
    pick(null)
  }, [featureId])

  function select(s) {
    pick(s)
    if (innerWidth < 801) expand(false)
    api.current?.easeTo({ center: s.at, duration: 650 })
  }

  function openFeature(id) {
    expand(true)
    toggle(false)
    pick(null)
    location.hash = 'workspace/' + id
  }

  return (
    <main className="workspace">
      <header>
        <button className="mobile" aria-label="Workspace menu" aria-expanded={nav} onClick={() => toggle(!nav)}><Menu /></button>
        <Brand />
        <div className="town"><MapPin />Kengeri Satellite Town <small>Bengaluru</small></div>
        <em>Simulation demo</em>
        <button title="About this demo" onClick={() => show(!help)}><Info /></button>
        <a className="workspace-back" href="#home" aria-label="Back to home"><ArrowLeft /><span>Home</span></a>
      </header>
      <article>
        <Map readings={current} analysis={analysis} network={network} api={api} select={select} wide={wide} />
        <nav aria-label="Workspace tools" className={nav ? 'expanded' : ''}>
          {features.map(({ title, Icon, id }) => (
            <button key={id} title={title} aria-label={title} className={active.id === id ? 'active' : ''} onClick={() => openFeature(id)}>
              <Icon /><span>{title}</span>
            </button>
          ))}
        </nav>
        {wide ? (
          <aside className="float" key={active.id}>
            <div className="heading"><h2>{title}</h2><button title="Collapse panel" onClick={() => expand(false)}><ChevronLeft /></button></div>
            {!['network', 'monitor'].includes(active.id) && <small className="fixture-note">Example only · Independent of sensor readings</small>}
            <Feature select={select} mapRef={api} telemetry={telemetry} analysis={analysis} onNetworkLoaded={setNetwork} />
          </aside>
        ) : (
          <button className="restore float" title="Open panel" onClick={() => expand(true)}><PanelLeft /></button>
        )}
        <div className="legend float"><i />Simulated pipe <u />Junction <Radio />Pressure <Waves />Inlet</div>
        {point && <section className="popup float">
          <button aria-label="Close selection" onClick={() => pick(null)}><X /></button>
          <strong>{point.id} {point.name}</strong>
          <p>{point.at[1].toFixed(5)}° N · {point.at[0].toFixed(5)}° E</p>
          {point.id ? (current?.[point.id] ?? 'No current reading') + ' · ' + telemetry.status : 'Map selection'}
        </section>}
        {help && <section className="about float"><strong>Explore the digital twin</strong>
          <p>Drag to pan, scroll to zoom, or right-drag to rotate and tilt. Select a sensor or any location.</p>
          Geography from OpenStreetMap. Building heights are illustrative. All pipes, sensors and readings are simulated. No live analysis or confirmed leaks.
        </section>}
          {analysis && analysis.status !== 'Normal' && <section className={'alert float alert-' + analysis.status.toLowerCase().replaceAll(' ', '-')}>
            <strong>{analysis.status === 'Suspected leak' ? 'Suspected leak' : analysis.status}</strong>
            <p>{analysis.zone ? 'Zone ' + analysis.zone : 'Sensor evidence'} · {analysis.reason}</p>
            {analysis.lossLitres != null && <span>{analysis.lossLitres} L estimated loss</span>}
            <button onClick={() => openFeature(analysis.zone ? 'location' : 'detection')}>{analysis.zone ? 'View localisation' : 'View details'}</button>
          </section>}
        <Replay feed={telemetry} openMonitor={() => openFeature('monitor')} />
      </article>
    </main>
  )
}

function Replay({ feed, openMonitor }) {
  const { live, source, choose, status, sample, position, end, seek, playing, play, speed, setSpeed } = feed
  return (
    <section className={'replay float' + (live ? ' is-live' : '')} aria-label="Sensor source and playback">
      {live ? <Radio/> : <Database/>}
      <select aria-label="Sensor source" value={source} onChange={e => choose(e.target.value)}>
        <option value="live">Live ESP32</option>
        <optgroup label="Local replay">
          {scenarioOptions.map(([id,label])=><option key={id} value={id}>{label}</option>)}
          {feed.hasImport && <option value="custom">Imported log</option>}
        </optgroup>
      </select>
      {live ? <>
        <strong className={sample ? 'receiving' : 'waiting'}>{status}</strong>
        <small>{sample ? 'Step ' + sample.step + ' · ' + values(sample).filter(Number.isFinite).length + '/4 sensors' : 'Public MQTT'}</small>
        <button className="view-trends" onClick={openMonitor}><Activity/>Trends</button>
      </> : <>
        <button title="Restart replay" aria-label="Restart replay" onClick={() => { play(false); seek(0) }}><RotateCcw /></button>
        <button className="play" disabled={!end} aria-label={playing ? 'Pause replay' : 'Play replay'}
          onClick={() => { if (position === end) seek(0); play(!playing) }}>{playing ? <Pause /> : <Play />}</button>
        <input aria-label="Replay position" type="range" min="0" max={end} value={position} onChange={e => seek(+e.target.value)} />
        <strong>{sample.step * 5} min</strong>
        <select aria-label="Replay speed" value={speed} onChange={e => setSpeed(+e.target.value)}>
          {[0.5, 1, 2, 4].map(n => <option key={n} value={n}>{n}×</option>)}
        </select>
      </>}
    </section>
  )
}
