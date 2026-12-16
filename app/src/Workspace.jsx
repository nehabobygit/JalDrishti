import React, { useEffect, useRef, useState } from 'react'
import { Radio, Waves, MapPin, ChevronLeft, PanelLeft, Play, Pause, RotateCcw, X, Info, Database, Menu, ArrowLeft } from 'lucide-react'
import Map from './map/Map'
import Brand from './ui/Brand'
import { features } from './featureRegistry'

export default function Workspace({ featureId }) {
  const api = useRef()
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
        <Map api={api} select={select} wide={wide} />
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
            <Feature select={select} mapRef={api} />
          </aside>
        ) : (
          <button className="restore float" title="Open panel" onClick={() => expand(true)}><PanelLeft /></button>
        )}
        <div className="legend float"><i />Simulated pipe <u />Junction <Radio />Pressure <Waves />Inlet</div>
        {point && <section className="popup float">
          <button aria-label="Close selection" onClick={() => pick(null)}><X /></button>
          <strong>{point.id} {point.name}</strong>
          <p>{point.at[1].toFixed(5)}° N · {point.at[0].toFixed(5)}° E</p>
          {point.id ? 'Simulated sensor' : 'Map selection'}
        </section>}
        {help && <section className="about float"><strong>Explore the digital twin</strong>
          <p>Drag to pan, scroll to zoom, or right-drag to rotate and tilt. Select a sensor or any location.</p>
          Geography from OpenStreetMap. Building heights are illustrative. All pipes, sensors and readings are simulated. No live analysis or confirmed leaks.
        </section>}
        <Replay />
      </article>
    </main>
  )
}

function Replay() {
  const [minute, seek] = useState(30)
  const [playing, play] = useState(false)
  useEffect(() => {
    if (!playing) return
    if (minute >= 60) { play(false); return }
    const timer = setTimeout(() => seek(minute + 5), 2000)
    return () => clearTimeout(timer)
  }, [playing, minute])
  return (
    <section className="replay float">
      <Database /><strong>CSV preview</strong>
      <button title="Reset preview" onClick={() => { play(false); seek(0) }}><RotateCcw /></button>
      <button className="play" title="Play or pause preview" onClick={() => { if (minute === 60) seek(0); play(!playing) }}>{playing ? <Pause /> : <Play />}</button>
      <input aria-label="Supply minute preview" type="range" min="0" max="60" step="5" value={minute} onChange={e => seek(+e.target.value)} />
      <strong>{minute} / 60 min</strong><small>3 of 4 sensors</small>
    </section>
  )
}
