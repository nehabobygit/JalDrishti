import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import ml from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { Plus, Minus, LocateFixed, Layers, Compass, Box, Radio, Waves } from 'lucide-react'
import { digitalTwin } from '../features/digitalTwinBundle'
import GoogleScene from './GoogleScene'
import { configured } from './googleLoader'
import { describe, activity, animate, pathPoint } from './network'
import { espNetwork, pressureColor, inletMotion } from './espNetwork'
import './scene.css'
import { style, groups } from './style'
import { classicCamera, applyClassic } from './classic'

const cityBounds = digitalTwin?.geography?.bounds_lon_lat ?? digitalTwin?.geography?.map_bounds ?? [77.4598797, 12.8334905, 77.7840639, 13.1426196]
const defaultCenter = digitalTwin?.geography?.center ?? [
  Number(((cityBounds[0] + cityBounds[2]) / 2).toFixed(5)),
  Number(((cityBounds[1] + cityBounds[3]) / 2).toFixed(5)),
]
const maxMapBounds = [
  [cityBounds[0] - 0.08, cityBounds[1] - 0.06],
  [cityBounds[2] + 0.08, cityBounds[3] + 0.06],
]
const defaultSensors = digitalTwin?.network?.sensors ?? []
const defaultLabels = digitalTwin?.landmarks ?? []

class SceneGuard extends React.Component {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error) { this.props.fail(error) }
  render() { return this.state.failed ? null : this.props.children }
}

export default function Map({ api, select, wide, readings, analysis, network, inletFlow, liveCircuit = false, startClassic = false, embedded = false }) {
  const local = useRef()
  // Open the workspace immediately, even when Google Maps fails to authenticate.
  const [view, switchView] = useState(startClassic ? 'Classic' : embedded && configured ? 'Standard' : 'Local')
  const [notice, inform] = useState('')
  const [loaded, markLoaded] = useState(false)
  const classic = view === 'Classic'
  const circuit = classic && liveCircuit
  const active = circuit ? espNetwork : network ?? digitalTwin?.network
  const googleView = !classic && view !== 'Local' && !!active
  function change(next) {
    const offline = next === 'Local' || next === 'Classic'
    if (!offline && (!configured || !active)) {
      inform(!active ? 'Network unavailable. Check the digital twin bundle.' : 'Google views need a restricted Maps key. Local map remains active.')
      return
    }
    if (offline) markLoaded(false)
    inform('')
    switchView(next)
  }
  function fail(error) {
    change('Local')
    const reason = String(error?.message || 'Check the browser key and WebGL.').replace(/AIza[\w-]+/g, '[redacted]').slice(0,160)
    inform('Google Maps unavailable. ' + reason + ' Local map active.')
  }
  const host = useRef(), [menu, setMenu] = useState(false), [status, setStatus] = useState('Loading Bengaluru network...')
  const [visible, set] = useState(Object.fromEntries(Object.keys(groups).map(k => [k, k !== 'Inspection zones' && k !== 'Terrain'])))
  const [bearing, rotate] = useState(0)
  const camera = (useClassic = classic) => {
    if (useClassic && circuit) {
      const testCamera = classicCamera(host.current, wide, embedded)
      return { ...testCamera, zoom: testCamera.zoom - .65, bearing: 0 }
    }
    const lonSpan = Math.max(0.03, cityBounds[2] - cityBounds[0])
    const w = embedded
      ? Math.max(260, host.current?.clientWidth || 600)
      : Math.max(280, innerWidth - (wide && innerWidth > 800 ? 340 : 40))
    const fittedZoom = Math.log2((w * 360) / (512 * lonSpan))
    return {
      center: defaultCenter,
      zoom: Math.max(9.6, Math.min(13.5, Number(fittedZoom.toFixed(2)))),
      pitch: useClassic ? 48 : embedded ? 28 : 34,
      bearing: useClassic ? -12 : -6,
      padding: { left: wide && innerWidth > 800 ? 310 : 0, right: 0, top: 10, bottom: 55 },
    }
  }
  useEffect(() => {
    let map
    try {
      map = local.current = api.current = new ml.Map({
        container: host.current,
        cooperativeGestures: embedded,
        style: style(),
        ...camera(false),
        maxBounds: maxMapBounds,
        maxZoom: 19,
        attributionControl: false,
      })
    } catch {
      setStatus('WebGL unavailable · Enable hardware acceleration')
      return
    }
    map.on('error', e => { console.error(e.error); setStatus('Map data unavailable · Reload') })
    map.once('load', () => setStatus(''))
    map.on('rotate', () => rotate(map.getBearing()))
    map.on('click', e => {
      if (e.originalEvent.target.closest('.pin')) return
      // Embedded browsers may retarget a marker click to the WebGL canvas.
      // Hit-test visible button bounds, including the offset for co-located sensors.
      const { clientX, clientY } = e.originalEvent
      for (const pin of map.getContainer().querySelectorAll('.pin:not([hidden])')) {
        const rect = pin.getBoundingClientRect()
        if (rect.width && clientX >= rect.left - 2 && clientX <= rect.right + 2 &&
            clientY >= rect.top - 2 && clientY <= rect.bottom + 2) {
          pin.click()
          return
        }
      }
      const hit = map.queryRenderedFeatures(e.point, { layers: ['border', 'nodes'] })[0]?.properties
      const at = e.lngLat.toArray()
      select(describe(hit || {}, at))
      if (embedded && hit) map.easeTo({ center: at, duration: 650 })
    })
    map.addControl(new ml.ScaleControl(), 'bottom-right')
    return () => { local.current = null; map.remove() }
  }, [])
  useEffect(() => {
    const map = local.current
    if (!classic || !map) return
    const previous = { center: map.getCenter(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() }
    if (circuit) map.jumpTo(camera())
    else map.easeTo({ ...camera(), duration: 750 })
    let restore
    const paint = () => { restore = applyClassic(map) }
    if (map.getLayer('border')) paint()
    else map.once('load', paint)
    return () => {
      if (local.current !== map) return
      map.off('load', paint)
      restore?.()
      map.jumpTo(previous)
    }
  }, [classic, circuit])
  useEffect(() => {
    const map = local.current
    if (!map || !active?.geojson) return
    const update = () => map.getSource('network')?.setData(active.geojson)
    if (map.getLayer('border')) update()
    else map.once('load', update)
    return () => map.off('load', update)
  }, [active])
  useEffect(() => {
    const map = local.current
    if (!map) return
    const update = () => {
      const zone = analysis?.zone
      if (zone) {
        map.setFilter('zones', ['==', ['get', 'zone'], zone])
        map.setPaintProperty('zones', 'line-color', analysis.status === 'Suspected leak' ? '#dc2636' : '#ffab36')
        map.setLayoutProperty('zones', 'visibility', 'visible')
        set(current => ({ ...current, 'Inspection zones': true }))
      } else {
        map.setLayoutProperty('zones', 'visibility', 'none')
        map.setFilter('zones', null)
        set(current => ({ ...current, 'Inspection zones': false }))
      }
    }
    if (map.getLayer('border')) update()
    else map.once('load', update)
    return () => map.off('load', update)
  }, [analysis?.zone, analysis?.status])
  useEffect(() => { local.current?.easeTo({ padding: camera().padding, duration: 400 }) }, [wide])
  function toggle(k) {
    const v = !visible[k], map = local.current
    if (googleView) {
      set({ ...visible, [k]: v })
    }
    if (!map?.getLayer('border')) return
    if (k === 'Terrain') map.setTerrain(v ? { source: 'elevation', exaggeration: 1 } : null)
    groups[k].forEach(id => map.setLayoutProperty(id, 'visibility', v ? 'visible' : 'none'))
    set({ ...visible, [k]: v })
  }
  const rate = useRef(null)
  useEffect(() => { rate.current = inletFlow }, [inletFlow])
  const flowing = circuit && visible['Simulated pipes'] && Number.isFinite(inletFlow) && inletFlow > 0
  useEffect(() => {
    const map = local.current
    if (!map || !flowing || status) return
    const advance = inletMotion()
    const markers = []
    const stop = animate(time => {
      advance(time, rate.current).forEach((point, i) => {
        if (!markers[i]) {
          const el = document.createElement('span')
          el.className = 'jd-flow-dot'
          el.setAttribute('aria-hidden', 'true')
          markers[i] = new ml.Marker({element: el}).setLngLat(point).addTo(map)
        } else markers[i].setLngLat(point)
      })
    })
    return () => {
      stop?.()
      markers.forEach(marker => marker.remove())
    }
  }, [flowing, status])
  useEffect(() => {
    const map = local.current
    if (!map || googleView || !active || status || !map.getLayer('zones')) return
    const previousColor = circuit && map.getPaintProperty('pipe','line-color')
    if (circuit) {
      const colors = active.geojson.features.flatMap(({properties:p}) =>
        [p.pressureId, pressureColor(readings?.[p.pressureId])])
      map.setPaintProperty('pipe','line-color',['match',['get','pressureId'],...colors,'#8697a6'])
    }
    const pulsing = visible['Inspection zones'] && analysis?.status === 'Suspected leak' && analysis.zone
    const flowFor = properties => !circuit && activity(properties, active.sensors, readings)
    const paths = active.geojson.features.filter(f => f.geometry.type === 'LineString' &&
      visible['Simulated pipes'] && flowFor(f.properties))
    const dots = paths.map(f => {
      const el = document.createElement('span')
      el.className = 'jd-flow-dot'
      const coords = f.geometry.coordinates
      const flow = flowFor(f.properties)
      const marker = new ml.Marker({ element: el }).setLngLat(pathPoint(coords, .5)).addTo(map)
      return { marker, coords, flow }
    })
    const stop = (dots.length || pulsing) && animate(t => {
      for (const { marker, coords, flow } of dots) {
        const phase = t * Math.min(.55, .12 + Math.abs(flow.value) / 100) % 1
        marker.setLngLat(pathPoint(coords, flow.direct ? (flow.value > 0 ? phase : 1-phase) : .5 + .43*Math.sin(phase*2*Math.PI)))
      }
      if (pulsing) map.setPaintProperty('zones', 'line-opacity', .38 + .18 * Math.sin(4*t))
    })
    return () => {
      if (stop) stop()
      if (circuit && local.current === map) map.setPaintProperty('pipe','line-color',previousColor)
      dots.forEach(({ marker }) => marker.remove())
      if (pulsing && map.getLayer('zones')) map.setPaintProperty('zones', 'line-opacity', .32)
    }
  }, [active, googleView, readings, visible, status, analysis?.status, analysis?.zone])
  const tools = [
    ['Map layers', Layers, () => setMenu(!menu)],
    ['Recenter', LocateFixed, () => api.current.easeTo(camera())],
    ['Face north', Compass, () => api.current.resetNorth()],
    ['Switch tilt', Box, () => api.current.tilt ? api.current.tilt() : api.current.easeTo({ pitch: api.current.getPitch() > 5 ? 0 : 52 })],
    ['Zoom in', Plus, () => api.current.zoomIn()],
    ['Zoom out', Minus, () => api.current.zoomOut()],
  ]
  return (
    <>
      <div id="map" ref={host} style={{ visibility: googleView && loaded ? 'hidden' : 'visible' }} />
      {googleView && <SceneGuard fail={fail}><GoogleScene {...{view, embedded, readings, analysis, visible, select, api, local, fail, rotate}}
        network={active} ready={() => markLoaded(true)} home={camera()} /></SceneGuard>}
      <div className="jd-views float" role="group" aria-label="Map view">
        {['Standard','Satellite','3D','Local','Classic'].map(v => <button key={v} aria-pressed={view === v}
          onClick={() => change(v)} title={v === 'Classic' ? 'Classic 3D · Kengeri' : v === 'Local' ? 'Offline map' : 'Google ' + v}>{v}</button>)}
        {(notice || (googleView && !loaded)) && <button className="jd-message" onClick={() => change('Local')}>
          {notice || 'Connecting to Google Maps… Return to local map'}</button>}
      </div>
      {local.current && <Pins readings={readings} map={local.current} show={visible.Monitoring} select={s => { select(s); if (embedded) local.current.easeTo({center:s.at, duration:650}) }} sensors={active?.sensors ?? defaultSensors} />}
      {!googleView && status && <button className="status float" onClick={() => location.reload()}>{status}</button>}
      <section className="tools">
        {tools.map(([t, I, action]) => (
          <button key={t} className="float" disabled={googleView ? !loaded : !local.current} title={t} aria-label={t} onClick={action}>
            <I style={{ transform: t === 'Face north' ? 'rotate(' + (-bearing) + 'deg)' : '' }} />
          </button>
        ))}
      </section>
      {menu && (
        <section className="layers float">
          <strong>Map layers</strong>
          {analysis?.zone && <button className="jd-focus" onClick={() => {
              const s = active?.sensors.find(item => item.zone === analysis.zone)
              if (s) { select({name: analysis.status + ' · Zone ' + analysis.zone, at:s.at}); api.current.easeTo({center:s.at, duration:650}); setMenu(false) }
            }}>Focus zone {analysis.zone}</button>}
          <small>Moving light shows inlet activity. Branch rates are unknown.</small>
          {googleView && <small>Google controls terrain and base features. Local layers remain available in Local.</small>}
          {Object.keys(groups).map(k => (
            !(googleView && ['Terrain','Water bodies','3D buildings','Streets'].includes(k)) && <label key={k}>{k}<input type="checkbox" checked={visible[k]} onChange={() => toggle(k)} /></label>
          ))}
        </section>
      )}
      {!googleView && <footer>OpenFreeMap · OpenMapTiles · <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a></footer>}
    </>
  )
}

function Pins({ map, show, select, readings, sensors }) {
  const sensorPoints = sensors ?? defaultSensors
  // MapLibre owns marker containers. React owns only the contents of each pin.
  const containers = useMemo(() => [...sensorPoints, ...defaultLabels].map(() =>
    document.createElement('div')), [sensorPoints])
  useEffect(() => {
    const markers = containers
      .map((element, i) => new ml.Marker({ element, anchor: 'bottom' })
        .setLngLat(sensorPoints[i]?.at || defaultLabels[i - sensorPoints.length].slice(1))
        .addTo(map))
    function declutter() {
      map.getContainer().classList.toggle('jd-compact', sensorPoints.length > 8 && map.getZoom() < 13.2)
      const points = sensorPoints.map(s => map.project(s.at))
      defaultLabels.forEach(([, x, y], i) => {
        const el = containers[i + sensorPoints.length]
        if (!el) return
        const p = map.project([x, y])
        el.style.visibility = show && points.some(q => Math.abs(q.x - p.x) < 118 && Math.abs(q.y - p.y - 15) < 42)
          ? 'hidden'
          : 'visible'
      })
    }
    declutter()
    map.on('move', declutter)
    return () => { map.off('move', declutter); markers.forEach(m => m.remove()) }
  }, [show, sensorPoints, containers, map])
  return [...sensorPoints, ...defaultLabels].map((s, i) => {
    const isFlow = s.id ? (s.kind === 'flow' || s.id === 'Q0' || s.id.endsWith('-Q0')) : false
    const shortId = s.id && s.id.startsWith('BLR-') ? s.id.slice(4) : s.id
    return createPortal(
      <>
        {s.id ? (
          <button
            hidden={!show}
            className={'pin ' + (isFlow ? 'source' : '') + (readings?.[s.id] === 'Offline' ? ' offline' : '')}
            data-offset={sensorPoints.some(other => other !== s && other.kind === 'flow' && other.at[0] === s.at[0] && other.at[1] === s.at[1]) || undefined}
            onClick={event => {
              event.stopPropagation()
              select(s)
              if (sensorPoints.length > 8 && map.getZoom() < 13.2) map.easeTo({center:s.at,zoom:13.5,duration:650})
            }}
            title={[s.id, s.name, readings?.[s.id]].filter(Boolean).join(' · ')}
          >
            {isFlow ? <Waves /> : <Radio />}<span className="jd-id">{shortId}</span>
            {readings?.[s.id] && <span className="pin-value">{readings[s.id]}</span>}
          </button>
        ) : (
          <span className="place">{s[0]}</span>
        )}
      </>, containers[i], s.id || s[0] || String(i)
    )
  })
}
