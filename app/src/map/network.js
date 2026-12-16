// GeoJSON always stays in [longitude, latitude] order until the renderer boundary.
export const latLng = ([lng, lat]) => ({ lng, lat })
export const closed = p => String(p.status).toLowerCase() === 'closed'
export const zoneColor = analysis => analysis?.status === 'Suspected leak' ? '#dc2636' : '#ffab36'

export function describe(p, at) {
  const parts = [p.pipe_id || p.node_id || p.id, p.kind, p.zone && 'Zone ' + p.zone,
    p.status, p.from_node && p.to_node && p.from_node + ' → ' + p.to_node]
  return { name: parts.filter(Boolean).join(' · ') || 'Selected location', at }
}

// A zone inlet is an activity indicator only. Never infer branch rates or direction.
export function activity(properties, sensors, readings) {
  if (closed(properties) || !readings) return null
  const flows = sensors.filter(s => s.kind === 'flow' || s.id === 'Q0')
  const direct = flows.find(s => s.pipeId && s.pipeId === properties.pipe_id)
  const matches = flows.filter(s => properties.zone && s.zone === properties.zone)
  const sensor = direct || (properties.kind !== 'interzone' && matches.length === 1 && matches[0])
  const value = Number.parseFloat(readings[sensor?.id])
  return sensor && Number.isFinite(value) && value !== 0 ? { value, direct: !!direct } : null
}

export function pathPoint(coords, fraction) {
  const pos = Math.min(1, Math.max(0, fraction)) * (coords.length - 1)
  const i = Math.min(coords.length - 2, Math.floor(pos))
  return coords[i].map((v, axis) => v + (coords[i+1][axis] - v) * (pos - i))
}

export function animate(draw) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  let frame, last = 0
  function tick(t) {
    if (t - last >= 75 && !document.hidden) { last = t; draw(t / 1000) }
    frame = requestAnimationFrame(tick)
  }
  frame = requestAnimationFrame(tick)
  return () => cancelAnimationFrame(frame)
}
