import React, { useEffect, useRef, useState } from 'react'
import ml from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { Plus, Minus, LocateFixed, Layers, Compass, Box, Radio, Waves } from 'lucide-react'
import { digitalTwin } from '../features/digitalTwinBundle'
import { style, groups } from './style'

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

export default function Map({ api, select, wide, readings, analysis, network, embedded = false }) {
  const host = useRef(), [menu, setMenu] = useState(false), [status, setStatus] = useState('Loading Bengaluru network...')
  const [visible, set] = useState(Object.fromEntries(Object.keys(groups).map(k => [k, k !== 'Inspection zones' && k !== 'Terrain'])))
  const [bearing, rotate] = useState(0)
  const camera = () => {
    const lonSpan = Math.max(0.03, cityBounds[2] - cityBounds[0])
    const w = embedded
      ? Math.max(260, host.current?.clientWidth || 600)
      : Math.max(280, innerWidth - (wide && innerWidth > 800 ? 340 : 40))
    const fittedZoom = Math.log2((w * 360) / (512 * lonSpan))
    return {
      center: defaultCenter,
      zoom: Math.max(9.6, Math.min(13.5, Number(fittedZoom.toFixed(2)))),
      pitch: embedded ? 28 : 34,
      bearing: -6,
      padding: { left: wide && innerWidth > 800 ? 310 : 0, right: 0, top: 10, bottom: 55 },
    }
  }
  useEffect(() => {
    let map
    try {
      map = api.current = new ml.Map({
        container: host.current,
        cooperativeGestures: embedded,
        style: style(),
        ...camera(),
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
      const zone = map.queryRenderedFeatures(e.point, { layers: ['border', 'nodes'] })[0]?.properties.zone
      const zoneName = zone && digitalTwin?.zones?.[zone]?.name ? `Zone ${zone} · ${digitalTwin.zones[zone].name}` : zone ? 'Zone ' + zone : 'Selected location'
      select({ name: zoneName, at: e.lngLat.toArray() })
    })
    map.addControl(new ml.ScaleControl(), 'bottom-right')
    return () => map.remove()
  }, [])
  useEffect(() => {
    const map = api.current
    if (!map || !network?.geojson) return
    const update = () => map.getSource('network')?.setData(network.geojson)
    if (map.isStyleLoaded()) update()
    else map.once('load', update)
    return () => map.off('load', update)
  }, [network])
  useEffect(() => {
    const map = api.current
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
      }
    }
    if (map.isStyleLoaded()) update()
    else map.once('load', update)
    return () => map.off('load', update)
  }, [analysis?.zone, analysis?.status])
  useEffect(() => { api.current?.easeTo({ padding: camera().padding, duration: 400 }) }, [wide])
  function toggle(k) {
    const v = !visible[k], map = api.current
    if (k === 'Terrain') map.setTerrain(v ? { source: 'elevation', exaggeration: 1 } : null)
    groups[k].forEach(id => map.setLayoutProperty(id, 'visibility', v ? 'visible' : 'none'))
    set({ ...visible, [k]: v })
  }
  const tools = [
    ['Map layers', Layers, () => setMenu(!menu)],
    ['Recenter', LocateFixed, () => api.current.easeTo(camera())],
    ['Face north', Compass, () => api.current.resetNorth()],
    ['Switch tilt', Box, () => api.current.easeTo({ pitch: api.current.getPitch() > 5 ? 0 : 52 })],
    ['Zoom in', Plus, () => api.current.zoomIn()],
    ['Zoom out', Minus, () => api.current.zoomOut()],
  ]
  return (
    <>
      <div id="map" ref={host} />
      {api.current && <Pins readings={readings} map={api.current} show={visible.Monitoring} select={select} sensors={network?.sensors ?? defaultSensors} />}
      {status && <button className="status float" onClick={() => location.reload()}>{status}</button>}
      <section className="tools">
        {tools.map(([t, I, action]) => (
          <button key={t} className="float" disabled={Boolean(status)} title={t} aria-label={t} onClick={action}>
            <I style={{ transform: t === 'Face north' ? 'rotate(' + (-bearing) + 'deg)' : '' }} />
          </button>
        ))}
      </section>
      {menu && (
        <section className="layers float">
          <strong>Map layers</strong>
          {Object.keys(groups).map(k => (
            <label key={k}>{k}<input type="checkbox" checked={visible[k]} onChange={() => toggle(k)} /></label>
          ))}
        </section>
      )}
      <footer>OpenFreeMap · OpenMapTiles · <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a></footer>
    </>
  )
}

function Pins({ map, show, select, readings, sensors }) {
  const refs = useRef([])
  const sensorPoints = sensors ?? []
  useEffect(() => {
    const markers = refs.current
      .filter(Boolean)
      .map((element, i) => new ml.Marker({ element, anchor: 'bottom' })
        .setLngLat(sensorPoints[i]?.at || defaultLabels[i - sensorPoints.length].slice(1))
        .addTo(map))
    function declutter() {
      const points = sensorPoints.map(s => map.project(s.at))
      defaultLabels.forEach(([, x, y], i) => {
        const el = refs.current[i + sensorPoints.length]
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
  }, [show, sensorPoints])
  return [...sensorPoints, ...defaultLabels].map((s, i) => {
    const isFlow = s.id ? (s.kind === 'flow' || s.id === 'Q0' || s.id.endsWith('-Q0')) : false
    const shortId = s.id && s.id.startsWith('BLR-') ? s.id.slice(4) : s.id
    return (
      <div key={s.id || s[0] || i} ref={e => refs.current[i] = e}>
        {s.id ? (
          <button
            hidden={!show}
            className={'pin ' + (isFlow ? 'source' : '') + (readings?.[s.id] === 'Offline' ? ' offline' : '')}
            onClick={() => select(s)}
            title={`${s.id} · ${s.name}`}
          >
            {isFlow ? <Waves /> : <Radio />}{shortId}
            {readings?.[s.id] && <span className="pin-value">{readings[s.id]}</span>}
          </button>
        ) : (
          <span className="place">{s[0]}</span>
        )}
      </div>
    )
  })
}
