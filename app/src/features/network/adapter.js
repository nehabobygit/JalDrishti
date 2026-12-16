function csvRow(line) {
  const cells = []
  let cell = '', quoted = false
  for (let i = 0; i < line.length; i++) {
    const character = line[i]
    if (character === '"' && line[i + 1] === '"' && quoted) {
      cell += '"'
      i++
    } else if (character === '"') {
      quoted = !quoted
    } else if (character === ',' && !quoted) {
      cells.push(cell.trim())
      cell = ''
    } else {
      cell += character
    }
  }
  if (quoted) throw Error('CSV contains an unclosed quoted field.')
  cells.push(cell.trim())
  return cells
}

function table(text, name) {
  if (typeof text !== 'string' || text.length > 1_000_000) {
    throw Error(name + ' must be a text file smaller than 1 MB.')
  }
  const lines = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/).filter(Boolean)
  if (lines.length < 2) throw Error(name + ' needs a header and at least one row.')
  const headers = csvRow(lines[0]).map(value => value.toLowerCase().replace(/[\s-]+/g, '_'))
  if (new Set(headers).size !== headers.length) throw Error(name + ' has duplicate column names.')
  return lines.slice(1).map((line, index) => {
    const values = csvRow(line)
    if (values.length !== headers.length) throw Error(name + ' row ' + (index + 2) + ' has the wrong number of columns.')
    return Object.fromEntries(headers.map((header, i) => [header, values[i]]))
  })
}

function field(row, ...names) {
  for (const name of names) if (row[name] != null && row[name] !== '') return row[name]
  return null
}

function numberField(row, label, ...names) {
  const value = Number(field(row, ...names))
  if (!Number.isFinite(value)) throw Error(label + ' must be a finite number.')
  return value
}

export function parseNetworkFiles({ nodesText, pipesText, sensorsText }) {
  const nodesRows = table(nodesText, 'nodes.csv')
  const pipesRows = table(pipesText, 'pipes.csv')
  const sensorsRows = table(sensorsText, 'sensors.csv')
  const nodes = new Map()

  for (const row of nodesRows) {
    const id = field(row, 'id', 'node_id')
    if (!id || nodes.has(id)) throw Error('Every node needs a unique ID.')
    const latitude = numberField(row, 'Node latitude', 'latitude', 'lat')
    const longitude = numberField(row, 'Node longitude', 'longitude', 'lon', 'lng')
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      throw Error('Node ' + id + ' has coordinates outside valid latitude/longitude ranges.')
    }
    nodes.set(id, { id, latitude, longitude, zone: field(row, 'zone') || '' })
  }

  const features = []
  const adjacency = new Map([...nodes.keys()].map(id => [id, new Set()]))
  for (const row of pipesRows) {
    const id = field(row, 'pipe_id', 'id')
    const from = field(row, 'from', 'from_node', 'start_node', 'node1')
    const to = field(row, 'to', 'to_node', 'end_node', 'node2')
    if (!id || !from || !to || from === to) throw Error('Each pipe needs an ID and two distinct endpoint IDs.')
    const start = nodes.get(from), end = nodes.get(to)
    if (!start || !end) throw Error('Pipe ' + id + ' references a node missing from nodes.csv.')
    const status = (field(row, 'status') || 'open').toLowerCase()
    if (status !== 'closed') {
      adjacency.get(from).add(to)
      adjacency.get(to).add(from)
    }
    features.push({
      type: 'Feature',
      properties: { id, zone: start.zone || end.zone, status },
      geometry: { type: 'LineString', coordinates: [
        [start.longitude, start.latitude], [end.longitude, end.latitude],
      ] },
    })
  }

  for (const node of nodes.values()) {
    features.push({
      type: 'Feature',
      properties: { id: node.id, zone: node.zone },
      geometry: { type: 'Point', coordinates: [node.longitude, node.latitude] },
    })
  }

  const sensors = new Map()
  for (const row of sensorsRows) {
    const id = field(row, 'id', 'sensor_id')
    const location = field(row, 'location', 'node_id', 'location_id')
    const node = nodes.get(location)
    if (!id || sensors.has(id) || !node) throw Error('Sensor ' + (id || '(missing ID)') + ' must reference a unique node ID.')
    const zone = node.zone || (id === 'Q0' ? '' : id.slice(1))
    sensors.set(id, {
      id,
      nodeId: location,
      name: id === 'Q0' ? 'Reservoir' : 'Zone ' + zone + ' (' + location + ')',
      at: [node.longitude, node.latitude],
      unit: field(row, 'unit') || (id === 'Q0' ? 'L/s' : 'm'),
    })
  }

  const required = ['Q0', 'P1', 'P2', 'P3']
  const missing = required.filter(id => !sensors.has(id))
  if (missing.length) throw Error('sensors.csv is missing required channels: ' + missing.join(', ') + '.')
  const inletNode = field(sensorsRows.find(row => field(row, 'id', 'sensor_id') === 'Q0'), 'location', 'node_id', 'location_id')
  const reached = new Set([inletNode])
  const pending = [inletNode]
  while (pending.length) {
    for (const next of adjacency.get(pending.shift()) || []) {
      if (!reached.has(next)) { reached.add(next); pending.push(next) }
    }
  }
  const disconnectedNodes = [...nodes.keys()].filter(id => !reached.has(id))

  return {
    geojson: { type: 'FeatureCollection', features },
    sensors: required.map(id => sensors.get(id)),
    counts: {
      nodes: nodes.size, pipes: pipesRows.length, sensors: sensors.size,
      connectedNodes: reached.size, disconnectedNodes,
    },
  }
}
