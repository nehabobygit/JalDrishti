import ml from 'maplibre-gl'

// Camera and place labels from the original Kengeri map. All network
// geometry and telemetry continue to come from the active workspace.
const landmarks = [
  ['Kengeri Church', 77.48672, 12.92848],
  ['National Public School', 77.4889, 12.92236],
  ['Kengeri Lake', 77.48723, 12.91593],
  ['Kengeri Railway Station', 77.48235, 12.91658],
  ['Kengeri Club', 77.47287, 12.9234],
]

export function classicCamera(host, wide, embedded) {
  const left = wide && innerWidth > 800 ? 310 : 0
  const width = Math.max(280, (host?.clientWidth || innerWidth) - left)
  const height = Math.max(220, host?.clientHeight || innerHeight)
  return {
    center: [77.4855, 12.9235],
    zoom: Math.min(embedded ? 15.75 : 16, Math.log2(Math.min(width * 75, height * 94))),
    pitch: 48, bearing: -12,
    padding: { left, right: 0, top: 10, bottom: 55 },
  }
}

export function applyClassic(map) {
  const overrides = [
    ['boundary-fill', 'fill-opacity', 0.06],
    ['border', 'line-width', ['match', ['get', 'kind'], 'interzone', 7, 11]],
    ['pipe', 'line-width', ['match', ['get', 'kind'], 'interzone', 4, 7]],
    ['shine', 'line-width', 3],
    ['zones', 'line-width', 32],
  ]
  const previous = overrides.map(([id, key, value]) => {
    const old = map.getPaintProperty(id, key)
    map.setPaintProperty(id, key, value)
    return [id, key, old]
  })
  const labels = landmarks.map(([name, lng, lat]) => {
    const element = document.createElement('span')
    element.className = 'place jd-landmark'
    element.textContent = name
    return new ml.Marker({ element }).setLngLat([lng, lat]).addTo(map)
  })
  function update() {
    for (const label of labels) label.getElement().hidden = map.getZoom() < 14
  }
  update()
  map.on('zoom', update)
  return () => {
    map.off('zoom', update)
    labels.forEach(label => label.remove())
    previous.forEach(([id, key, value]) => map.setPaintProperty(id, key, value))
  }
}
