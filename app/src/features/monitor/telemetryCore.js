export const broker = 'wss://broker.emqx.io:8084/mqtt'
export const topic = 'jaldrishti/demo/2316d346bcf644a993dc/readings'
export const channels = ['Q0', 'P1', 'P2', 'P3']
export const historyLimit = 60
export const staleMs = 12000
const header = 'run,step,flow_lps,p1_m,p2_m,p3_m'

export const EXAMPLE_LABELS = {
  'city-normal': 'Citywide · Normal supply',
  'city-refill': 'Citywide · Tank refill',
}

export const SCENARIO_DISPLAY_NAMES = {
  normal: 'Normal supply',
  healthy_refill: 'Tank refill',
  refill: 'Tank refill',
  consumption_spike: 'Consumption spike',
  spike: 'Consumption spike',
  gradual: 'Gradual leakage',
  sudden: 'Sudden leakage',
  pressure_outage: 'Pressure sensor outage',
  offline: 'Pressure sensor outage',
}

export function formatExampleLabel(id, meta, zones) {
  if (EXAMPLE_LABELS[id]) return EXAMPLE_LABELS[id]
  if (meta) {
    const zoneName = meta.targetZone && meta.targetZone !== 'citywide'
      ? `${meta.targetZone}${zones?.[meta.targetZone]?.name ? ' (' + zones[meta.targetZone].name + ')' : ''}`
      : 'Citywide'
    const scenarioText = SCENARIO_DISPLAY_NAMES[meta.scenario] || String(meta.scenario || '').replaceAll('_', ' ')
    return `${zoneName} · ${scenarioText}`
  }
  return id
}

export function isCitywideSample(sample) {
  return Boolean(sample && sample.sensors && typeof sample.sensors === 'object' && !Array.isArray(sample.sensors))
}

export function values(sample, stationIds = channels) {
  if (!sample) return stationIds.map(() => null)
  if (isCitywideSample(sample)) {
    return stationIds.map(id => (sample.sensors[id] === undefined ? null : sample.sensors[id]))
  }
  return [sample.flow_lps, ...(Array.isArray(sample.head_m) ? sample.head_m : [null, null, null])]
}

export function displayReading(value, unitOrIndex) {
  if (value == null) return 'Offline'
  const unit = typeof unitOrIndex === 'string'
    ? unitOrIndex
    : unitOrIndex === 0
      ? 'L/s'
      : 'm'
  return `${value.toFixed(2)} ${unit}`
}

export function sampleReadingsMap(sample, sensorList = []) {
  if (!sample) return null
  if (isCitywideSample(sample)) {
    const out = {}
    for (const s of sensorList) {
      const unit = s.unit || (s.kind === 'flow' || s.legacyId === 'Q0' ? 'L/s' : 'm')
      out[s.id] = displayReading(sample.sensors[s.id] ?? null, unit)
    }
    for (const [id, v] of Object.entries(sample.sensors)) {
      if (!(id in out)) {
        out[id] = displayReading(v, id.endsWith('-Q0') || id === 'Q0' ? 'L/s' : 'm')
      }
    }
    return out
  }
  const vals = values(sample)
  return Object.fromEntries(channels.map((id, i) => [id, displayReading(vals[i], i)]))
}

export function countActiveChannels(sample, sensorList = []) {
  if (!sample) return { active: 0, total: sensorList.length || 4 }
  if (isCitywideSample(sample)) {
    const keys = sensorList.length ? sensorList.map(s => s.id) : Object.keys(sample.sensors)
    const active = keys.filter(id => Number.isFinite(sample.sensors[id])).length
    return { active, total: keys.length }
  }
  const vals = values(sample)
  return { active: vals.filter(Number.isFinite).length, total: vals.length }
}

function checkCitywide(sample, live = false) {
  const { run, step, sensors } = sample ?? {}
  if (typeof run !== 'string' || !/^[a-zA-Z0-9][\w-]{0,39}$/.test(run)
    || !Number.isSafeInteger(step) || step < 0 || step > 0xffffffff
    || !sensors || typeof sensors !== 'object' || Array.isArray(sensors)) return null
  const clean = {}
  const entries = Object.entries(sensors)
  if (!entries.length) return null
  for (const [id, v] of entries) {
    if (!id) return null
    if (v === null) {
      clean[id] = null
      continue
    }
    const isFlow = id === 'Q0' || id.endsWith('-Q0')
    const ok = typeof v === 'number' && Number.isFinite(v) && (live ? v >= 0 && v <= (isFlow ? 40 : 120) : Math.abs(v) <= 1e6)
    if (!ok) return null
    clean[id] = v
  }
  return { run, step, sensors: clean }
}

function check(sample, live = false) {
  if (sample && sample.sensors && typeof sample.sensors === 'object' && !Array.isArray(sample.sensors)) {
    return checkCitywide(sample, live)
  }
  const { run, step, flow_lps, head_m } = sample ?? {}
  if (typeof run !== 'string' || !/^[a-zA-Z0-9][\w-]{0,39}$/.test(run)
    || !Number.isSafeInteger(step) || step < 0 || step > 0xffffffff
    || !Array.isArray(head_m) || head_m.length !== 3) return null
  const valid = [flow_lps, ...head_m].every((v, i) => v === null ||
    (Number.isFinite(v) && (live ? v >= 0 && v <= (i ? 40 : 20) : Math.abs(v) <= 1e6)))
  return valid ? { run, step, flow_lps, head_m } : null
}

export function decodeLive(text) {
  if (text.length > 2048) return null
  try { return check(JSON.parse(text), true) } catch { return null }
}

export function appendReading(history, next) {
  const last = history.at(-1)
  if (!last || next.run !== last.run) return [next]
  if (next.step <= last.step) return history
  return [...history.slice(1 - historyLimit), next]
}

export function toCSV(rows) {
  if (rows.length && isCitywideSample(rows[0])) {
    const sensorIds = [...new Set(rows.flatMap(r => Object.keys(r.sensors || {})))].sort()
    const cols = ['run', 'step', ...sensorIds]
    return [cols.join(','), ...rows.map(r => [r.run, r.step, ...sensorIds.map(id => r.sensors?.[id] ?? '')].join(','))].join('\n')
  }
  return [header, ...rows.map(r => [r.run, r.step, ...values(r)].join(','))].join('\n')
}

export function parseReplay(input) {
  if (input.length > 2_000_000) throw Error('Choose a log smaller than 2 MB.')
  const lines = input.trim().split(/\r?\n/).map(l => l.trim())
  const columns = lines[0].split(',').map(s => s.trim())
  const csv = columns[0].toLowerCase() === 'run' && columns[1]?.toLowerCase() === 'step'
  const ids = csv && columns.join(',').toLowerCase() !== header ? columns.slice(2) : null
  if (ids && (!ids.length || new Set(ids).size !== ids.length ||
      ids.some(id => !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(id)))) {
    throw Error('Check the sensor IDs in the CSV header.')
  }
  const rows = new Map()
  for (const [i, line] of lines.entries()) {
    if (!line || (csv ? i === 0 : !line.startsWith('{'))) continue
    let sample
    if (csv) {
      const [run, step, ...fields] = line.split(',').map(s => s.trim())
      const numbers = fields.map(s => s === '' ? null : Number(s))
      const reading = ids
        ? { sensors: Object.fromEntries(ids.map((id,j) => [id,numbers[j]])) }
        : { flow_lps: numbers[0], head_m: numbers.slice(1) }
      if (fields.length === columns.length - 2) sample = check({ run, step: step ? Number(step) : null, ...reading })
    } else {
      try { sample = check(JSON.parse(line)) } catch { /* Report the row below. */ }
    }
    if (!sample) throw Error('Check the reading on line ' + (i + 1) + '.')
    if (rows.size && rows.values().next().value.run !== sample.run) throw Error('Choose one run at a time.')
    if (rows.size && isCitywideSample(rows.values().next().value) !== isCitywideSample(sample)) throw Error('Use one sensor format per run.')
    if (rows.has(sample.step)) throw Error('Duplicate step on line ' + (i + 1) + '.')
    rows.set(sample.step, sample)
  }
  if (!rows.size) throw Error('Paste one JSON reading per line or use the CSV header ' + header)
  return [...rows.values()].sort((a, b) => a.step - b.step)
}
