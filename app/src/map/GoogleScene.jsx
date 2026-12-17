import React, { useEffect, useRef, useState } from 'react'
import { loadMaps } from './googleLoader'
import { activity, animate, closed, describe, latLng, pathPoint, zoneColor } from './network'

function lines(geometry) {
  if (!geometry) return []
  if (geometry.type === 'LineString') return [geometry.coordinates]
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.flat()
  if (['Polygon', 'MultiLineString'].includes(geometry.type)) return geometry.coordinates
  return []
}

function modeFor(view, visible) {
  if (view === 'Standard') return 'ROADMAP'
  return view === 'Satellite' || !visible.Streets ? 'SATELLITE' : 'HYBRID'
}

export default function GoogleScene({ view, embedded, network, readings, analysis, visible,
  select, api, local, fail, ready, home, rotate }) {
  const host = useRef()
  const [scene, setScene] = useState(null)
  const latest = useRef()
  latest.current = { readings, select, fail, ready, home, visible, view }
  useEffect(() => {
    let disposed = false, map, controller
    const failed = error => { if (!disposed) latest.current.fail(error) }
    const timeout = setTimeout(() => failed(new Error('The map timed out.')), 24000)
    const previous = window.gm_authFailure
    window.gm_authFailure = () => failed(new Error('Authentication failed'))
    loadMaps().then(lib => {
      if (disposed) return
      const base = local.current
      const center = base?.getCenter().toArray() ?? home.center
      const range = Math.max(200, 40000 * 2 ** (home.zoom - (base?.getZoom() ?? home.zoom)))
      map = new lib.Map3DElement({
        center: latLng(center), range, tilt: view === '3D' ? 50 : 0,
        heading: base?.getBearing() ?? 0, mode: modeFor(view, visible),
        defaultUIHidden: true, gestureHandling: embedded ? 'COOPERATIVE' : 'GREEDY',
      })
      const fly = opts => {
        map.stopCameraAnimation?.()
        const camera = { center: map.center, range: map.range, heading: map.heading, tilt: map.tilt, ...opts }
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) Object.assign(map, camera)
        else map.flyCameraTo({ endCamera: camera, durationMillis: 650 })
      }
      controller = {
        easeTo: ({ center, zoom }) => {
          if (!center) return
          fly({ center: latLng(center), range: zoom != null ? 40000 : Math.min(6500, map.range) })
        },
        getPitch: () => map.tilt,
        tilt: () => fly({ tilt: map.tilt > 5 ? 0 : 52 }),
        resetNorth: () => fly({ heading: 0 }),
        zoomIn: () => fly({ range: Math.max(80, map.range / 2) }),
        zoomOut: () => fly({ range: Math.min(160000, map.range * 2) }),
      }
      map.addEventListener('gmp-error', failed)
      map.addEventListener('gmp-steadychange', e => {
        if (disposed || !e.isSteady) return
        clearTimeout(timeout)
        latest.current.ready()
      })
      map.addEventListener('gmp-headingchange', () => rotate(map.heading))
      map.addEventListener('gmp-click', e => {
        if (e.target !== map || !e.position) return
        latest.current.select({ name: 'Selected location', at: [e.position.lng, e.position.lat] })
      })
      host.current.append(map)
      api.current = controller
      setScene({ map, lib, fly, view })
    }).catch(failed)
    return () => {
      disposed = true
      clearTimeout(timeout)
      window.gm_authFailure = previous
      if (controller && api.current === controller) {
        api.current = local.current
        if (local.current && map.center && map.range) {
          local.current.jumpTo({ center: [map.center.lng, map.center.lat], bearing: map.heading,
            pitch: Math.min(60, map.tilt), zoom: home.zoom + Math.log2(40000 / map.range) })
        }
      }
      map?.remove()
    }
  }, [])

  useEffect(() => {
    if (!scene) return
    const { map, fly } = scene
    const next = modeFor(view, visible)
    if (scene.view === view && map.mode === next) return
    const center = map.center
    const range = map.range
    const heading = map.heading
    scene.view = view
    map.mode = next
    fly({ center, range, heading, tilt: view === '3D' ? 48 : 0 })
  }, [scene, view, visible.Streets])

  const objects = useRef([])
  useEffect(() => {
    if (!scene) return
    const { map, lib } = scene
    const elements = []
    const add = (el, pick) => {
      if (pick) el.addEventListener('gmp-click', e => {
        e.stopPropagation()
        const point = pick(e)
        latest.current.select(point)
        if (embedded) api.current.easeTo({ center: point.at })
      })
      elements.push(el)
      map.append(el)
      return el
    }
    const line = (path, color, width, pick, altitude = 0) => {
      const Type = pick ? lib.Polyline3DInteractiveElement : lib.Polyline3DElement
      const shape = new Type({
        altitudeMode: altitude ? 'RELATIVE_TO_GROUND' : 'CLAMP_TO_GROUND',
        drawsOccludedSegments: true, strokeColor: color, strokeWidth: width,
        outerColor: '#ffffff', outerWidth: pick ? 0.22 : 0,
      })
      shape.path = path.map(at => ({ ...latLng(at), altitude }))
      return add(shape, pick)
    }
    try {
      if (visible['City boundary & corridors']) {
        for (const data of [network.boundaryGeojson, network.roadCorridorsGeojson]) {
          for (const f of data?.features ?? (data ? [data] : [])) {
            for (const path of lines(f.geometry)) line(path, '#7a98ab', 1)
          }
        }
      }
      for (const f of network.geojson.features) {
        const p = f.properties
        if (f.geometry.type === 'Point' && visible['Simulated pipes']) {
          const at = f.geometry.coordinates

          const dot = document.createElement('span')
          dot.className = 'jd-junction'
          // Use a small native pin for geographic junctions.
          if (lib.MarkerInteractiveElement) {
            const node = new lib.MarkerInteractiveElement({ position: latLng(at) })
            node.append(dot)
            add(node, () => describe(p, at))
          } else add(new lib.Marker3DInteractiveElement({ position: latLng(at) }), () => describe(p, at))
        }
        for (const path of lines(f.geometry)) {
          if (visible['Inspection zones'] && analysis?.zone && p.zone === analysis.zone) {
            const halo = line(path, zoneColor(analysis), 13, null, 7)
            objects.current.push({ halo })
          }
          if (!visible['Simulated pipes']) continue
          const color = closed(p) ? '#7a8998' : p.kind === 'interzone' ? '#2b86d6' : '#0064ce'
          line(path, color, p.kind === 'interzone' ? 5 : 8, e =>
            describe(p, e.position ? [e.position.lng, e.position.lat] : pathPoint(path, .5)), 12)
          if (!closed(p)) objects.current.push({ p, path })
        }
      }
      if (visible.Monitoring) for (const s of network.sensors) {
        if (lib.MarkerInteractiveElement) {
          const marker = new lib.MarkerInteractiveElement({ position: latLng(s.at) })
          const badge = document.createElement('span')
          badge.className = 'jd-meter ' + (s.kind === 'flow' ? 'jd-inlet' : '')
          if (s.kind === 'flow' && network.sensors.some(other =>
            other !== s && other.at[0] === s.at[0] && other.at[1] === s.at[1])) {
            badge.classList.add('jd-stack')
          }
          marker.append(badge)
          add(marker, () => s)
          objects.current.push({ marker, badge, sensor: s })
          continue
        }
        const marker = add(new lib.Marker3DInteractiveElement({
          position: { ...latLng(s.at), altitude: s.kind === 'flow' ? 75 : 24 },
          altitudeMode: 'RELATIVE_TO_GROUND', drawsWhenOccluded: true, extruded: true,
        }), () => s)
        objects.current.push({ marker, sensor: s })
      }
      for (const obj of objects.current) if (obj.path) {
        obj.create = () => line(obj.path, '#50f0ff', 4, null, 15)
      }
    } catch (error) { latest.current.fail(error) }
    return () => {
      elements.forEach(el => el.remove())
      objects.current = []
    }
  }, [scene, network, visible, analysis?.zone, analysis?.status])

  useEffect(() => {
    if (!scene) return
    const animated = []
    const refreshLabels = () => {
      for (const o of objects.current) if (o.marker) {
        const short = o.sensor.id.replace(/^BLR-/, '')
        const text = [short, readings?.[o.sensor.id]].filter(Boolean).join(' · ')
        o.marker.title = o.sensor.name + ' · ' + text
        const label = !(scene.map.range <= 10500 && scene.map.range > 0) ? (o.sensor.kind === 'flow' ? o.sensor.zone || short : null) : text
        if (o.badge) {
          o.badge.textContent = label || ''
          o.badge.classList.toggle('jd-offline', readings?.[o.sensor.id] === 'Offline')
        } else if (label) o.marker.label = label
        else o.marker.removeAttribute('label')
      }
    }
    refreshLabels()
    scene.map.addEventListener('gmp-rangechange', refreshLabels)
    for (const o of objects.current) {
      if (o.halo && analysis?.status === 'Suspected leak') animated.push(o)
      if (!o.path) continue
      o.flow = activity(o.p, network.sensors, readings)
      if (!o.flow) { if (o.pulse) o.pulse.path = []; continue }
      o.pulse ??= o.create()
      animated.push(o)
    }

    function draw(t) {
      for (const o of animated) {
        if (o.halo) { o.halo.strokeWidth = 14 + 3 * Math.sin(t * 4); continue }
        const phase = t * Math.min(.55, .12 + Math.abs(o.flow.value) / 100) % 1
        const f = o.flow.direct ? (o.flow.value > 0 ? phase : 1 - phase) : .5 + .43 * Math.sin(phase * 2 * Math.PI)
        const a = Math.max(0, f - .045), b = Math.min(1, f + .045)
        const n = o.path.length - 1
        const path = [pathPoint(o.path, a), ...o.path.slice(Math.floor(a*n)+1, Math.ceil(b*n)), pathPoint(o.path, b)]
        o.pulse.path = path.map(at => ({ ...latLng(at), altitude: 15 }))
      }
    }
    draw(performance.now()/1000)
    const stop = animated.length ? animate(draw) : null
    return () => {
      scene.map.removeEventListener('gmp-rangechange', refreshLabels)
      stop?.()
    }
  }, [scene, network, visible, readings, analysis?.zone, analysis?.status])
  return <div className="jd-google" ref={host} />
}
