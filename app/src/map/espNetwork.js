import { branches, stations } from '../mock/network'
import { pathPoint } from './network'

// Illustrate shared inlet activity, not measured branch velocities.
// Integrate elapsed time so changing Q0 never resets or jumps the particles.
export function inletMotion() {
  let phase = 0, last
  return (time, litres) => {
    const dt = last == null ? 0 : Math.min(.25, Math.max(0, time - last))
    last = time
    if (!Number.isFinite(litres) || litres <= 0) return []
    phase = (phase + dt * Math.min(20, litres) / 60) % 1
    return branches.flatMap(({path}) => [0, .25, .5, .75].map(offset =>
      pathPoint(path, (phase + offset) % 1)))
  }
}

// Display the four-channel stream only on the existing simulated A/B/C layout.
// Q0 indicates shared inlet activity. It does not measure individual branch rates.
export const espNetwork = {
  sensors: stations.map((s,i)=>({
    ...s, kind:i?'pressure':'flow', unit:i?'m':'L/s', zone:i?branches[i-1].zone:null
  })),
  geojson: {
    type:'FeatureCollection',
    features:branches.map(({zone,path},i)=>({
      type:'Feature',
      geometry:{type:'LineString',coordinates:path},
      properties:{zone,kind:'simulated',pipe_id:'Q0–'+stations[i+1].id,inletId:stations[0].id,pressureId:stations[i+1].id}
    }))
  }
}

// Darker blue represents higher reported pressure head. Grey means unavailable.
export function pressureColor(reading) {
  const metres = Number.parseFloat(reading)
  if (!Number.isFinite(metres)) return '#8697a6'
  const fraction = Math.max(0,Math.min(1,metres/40))
  return '#'+[46-42*fraction,197-130*fraction,228-58*fraction]
    .map(v=>Math.round(v).toString(16).padStart(2,'0')).join('')
}
