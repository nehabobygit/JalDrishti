import { digitalTwin } from '../features/digitalTwinBundle'

const root = location.origin + (import.meta.env.VITE_TILE_ROOT || '/tiles')
const bounds = digitalTwin?.geography?.map_bounds ?? [77.454, 12.898, 77.496, 12.939]
const initialNetworkData = digitalTwin?.network?.geojson ?? { type: 'FeatureCollection', features: [] }

const base = (id, type, layer, paint, filter) => ({ id, type, source: 'city', 'source-layer': layer, paint, ...filter && { filter } })
const road = (id, color, width) => base(id, 'line', 'transportation', { 'line-color': color, 'line-width': ['interpolate', ['linear'], ['zoom'], 13, .5, 17, ['match', ['get', 'class'], ['primary', 'secondary', 'tertiary'], width * 2, width]] })
const pipes = (id, color, width) => ({ id, type: 'line', source: 'network', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': width } })

export const groups = {
  'Simulated pipes': ['border', 'pipe', 'shine', 'nodes'],
  '3D buildings': ['blocks'],
  'Streets': ['edges', 'roads'],
  'Water bodies': ['water', 'streams'],
  'Terrain': [],
  'Monitoring': [],
  'Inspection zones': ['zones'],
}

export function style() {
  return {
    version: 8,
    sources: {
      city: { type: 'vector', tiles: [root + '/{x}-{y}.pbf'], minzoom: 14, maxzoom: 14, bounds },
      elevation: { type: 'raster-dem', tiles: [root + '/terrain.png'], minzoom: 12, maxzoom: 12, encoding: 'terrarium', tileSize: 256, bounds },
      network: { type: 'geojson', data: initialNetworkData },
    },
    layers: [
      { id: 'land', type: 'background', paint: { 'background-color': '#e5edf1' } },
      base('green', 'fill', 'landcover', { 'fill-color': '#c7e6d6' }),
      base('parks', 'fill', 'landuse', { 'fill-color': '#c0e4d1' }, ['in', 'class', 'park', 'grass', 'recreation_ground', 'cemetery']),
      base('water', 'fill', 'water', { 'fill-color': '#89d6f2' }),
      base('streams', 'line', 'waterway', { 'line-color': '#8bd5ef', 'line-width': 3 }),
      road('edges', '#d1dee6', 12), road('roads', '#fff', 10),
      base('blocks', 'fill-extrusion', 'building', { 'fill-extrusion-color': '#f9fcff', 'fill-extrusion-height': ['max', 8, ['to-number', ['get', 'render_height'], 8]], 'fill-extrusion-opacity': .87 }),
      { ...pipes('zones', '#ffab36', 32), paint: { 'line-width': 32, 'line-color': '#ffab36', 'line-opacity': .32 }, layout: { visibility: 'none' } },
      pipes('border', '#ffffff', 11),
      pipes('pipe', ['match', ['get', 'status'], 'closed', '#7a8998', '#0064ce'], 7),
      { ...pipes('shine', '#38cafa', 3), filter: ['!=', ['get', 'status'], 'closed'] },
      { id: 'nodes', type: 'circle', source: 'network', filter: ['==', '$type', 'Point'], paint: { 'circle-radius': 4, 'circle-color': 'white', 'circle-stroke-color': '#0667cf', 'circle-stroke-width': 2 } },
    ],
  }
}
