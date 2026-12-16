export const broker = 'wss://broker.emqx.io:8084/mqtt'
export const topic = 'jaldrishti/demo/2316d346bcf644a993dc/readings'
export const channels = ['Q0', 'P1', 'P2', 'P3']
export const historyLimit = 60
export const staleMs = 12000
const header = 'run,step,flow_lps,p1_m,p2_m,p3_m'
export const scenarioOptions = [
  ['normal', 'Normal supply'],
  ['refill', 'Tank refill'],
  ['drop', 'Slow leak · illustrative'],
  ['sudden', 'Sudden leak · illustrative'],
  ['gap', 'P2 offline'],
]

export function values(sample) {
  return sample ? [sample.flow_lps, ...sample.head_m] : [null, null, null, null]
}

export function displayReading(value, index) {
  return value == null ? 'Offline' : value.toFixed(2) + (index ? ' m' : ' L/s')
}

// Restrict public packets to the simulated instrument ranges. Replay can
// also accept different ranges from a hydraulic model.
function check(sample, live = false) {
  const { run, step, flow_lps, head_m } = sample ?? {}
  if (typeof run !== 'string' || !/^[a-zA-Z0-9][\w-]{0,39}$/.test(run)
    || !Number.isSafeInteger(step) || step < 0 || step > 0xffffffff
    || !Array.isArray(head_m) || head_m.length !== 3) return null
  const valid = [flow_lps, ...head_m].every((v, i) => v === null ||
    (Number.isFinite(v) && (live ? v >= 0 && v <= (i ? 40 : 20) : Math.abs(v) <= 1e6)))
  return valid ? { run, step, flow_lps, head_m } : null
}

export function decodeLive(text) {
  if (text.length > 512) return null
  try { return check(JSON.parse(text), true) } catch { return null }
}

export function appendReading(history, next) {
  const last = history.at(-1)
  if (!last || next.run !== last.run) return [next]
  if (next.step <= last.step) return history
  return [...history.slice(1 - historyLimit), next]
}

export function toCSV(rows) {
  return [header, ...rows.map(r => [r.run, r.step, ...values(r)].join(','))].join('\n')
}

export function parseReplay(input) {
  if (input.length > 1_000_000) throw Error('Choose a log smaller than 1 MB.')
  const lines = input.trim().split(/\r?\n/).map(l => l.trim())
  const csv = lines[0].toLowerCase() === header
  const rows = new Map()
  for (const [i, line] of lines.entries()) {
    if (!line || (csv ? i === 0 : !line.startsWith('{'))) continue
    let sample
    if (csv) {
      const [run, step, ...fields] = line.split(',').map(s => s.trim())
      const [flow_lps, ...head_m] = fields.map(s => s === '' ? null : Number(s))
      sample = check({ run, step: step ? Number(step) : null, flow_lps, head_m })
    } else {
      try { sample = check(JSON.parse(line)) } catch { /* Report the row below. */ }
    }
    if (!sample) throw Error('Check the reading on line ' + (i + 1) + '.')
    if (rows.size && rows.values().next().value.run !== sample.run) throw Error('Choose one run at a time.')
    if (rows.has(sample.step)) throw Error('Duplicate step on line ' + (i + 1) + '.')
    rows.set(sample.step, sample)
  }
  if (!rows.size) throw Error('Paste one JSON reading per line or use the CSV header ' + header)
  return [...rows.values()].sort((a, b) => a.step - b.step)
}

export const examples = {
  normal: parseReplay(header + '\n' + [
    'r-normal,0,10.2,30.1,29.8,30.0', 'r-normal,1,10.4,30.0,29.7,29.9',
    'r-normal,2,10.3,30.2,29.9,30.1', 'r-normal,3,10.2,30.1,29.8,30.0',
    'r-normal,4,10.4,30.0,29.7,29.9', 'r-normal,5,10.3,30.2,29.9,30.1',
    'r-normal,6,10.2,30.1,29.8,30.0', 'r-normal,7,10.4,30.0,29.7,29.9',
    'r-normal,8,10.3,30.2,29.9,30.1', 'r-normal,9,10.2,30.1,29.8,30.0',
  ].join('\n')),
  refill: parseReplay(header + '\n' + [
    'r-refill,0,10.2,30.1,29.8,30.0', 'r-refill,1,10.4,30.0,29.7,29.9',
    'r-refill,2,10.3,30.2,29.9,30.1', 'r-refill,3,11.0,29.8,29.4,29.7',
    'r-refill,4,12.0,29.5,29.1,29.4', 'r-refill,5,12.7,29.3,28.9,29.2',
    'r-refill,6,12.4,29.4,29.0,29.3', 'r-refill,7,11.8,29.6,29.2,29.5',
    'r-refill,8,10.9,29.9,29.5,29.8', 'r-refill,9,10.4,30.0,29.7,29.9',
  ].join('\n')),
  drop: parseReplay(header + '\n' + [
    'r17,0,10.2,30.1,29.8,30', 'r17,1,10.4,30,29.7,29.9',
    'r17,2,10.3,30.2,29.9,30.1', 'r17,3,11.2,29.8,28.5,29.7',
    'r17,4,12.5,29.5,26.2,29.4', 'r17,5,13.1,29.2,24.5,29.1',
    'r17,6,13.8,29,23.1,28.9', 'r17,7,14.2,28.8,22.4,28.7',
    'r17,8,14.5,28.7,21.8,28.6', 'r17,9,14.8,28.5,21.2,28.4',
  ].join('\n')),
  sudden: parseReplay(header + '\n' + [
    'r-sudden,0,10.2,30.1,29.8,30.0', 'r-sudden,1,10.4,30.0,29.7,29.9',
    'r-sudden,2,10.3,30.2,29.9,30.1', 'r-sudden,3,10.5,30.1,29.8,30.0',
    'r-sudden,4,14.8,28.2,21.4,27.9', 'r-sudden,5,15.2,28.0,20.8,27.7',
    'r-sudden,6,15.0,28.1,20.9,27.8', 'r-sudden,7,14.9,28.2,21.0,27.9',
    'r-sudden,8,14.7,28.3,21.2,28.0', 'r-sudden,9,14.6,28.4,21.3,28.1',
  ].join('\n')),
  gap: parseReplay(header + '\n' + [
    'r18,0,10.1,30,30.4,29.8', 'r18,1,10.3,30.1,30.2,29.6',
    'r18,2,11,29.8,29.6,29.1', 'r18,3,12.5,28.4,,26.3',
    'r18,4,12.1,28.6,,27.2', 'r18,5,11.8,29.1,,28.3',
    'r18,6,10.5,29.9,30.1,29.5', 'r18,7,10.2,30,30.3,29.8',
  ].join('\n')),
}
