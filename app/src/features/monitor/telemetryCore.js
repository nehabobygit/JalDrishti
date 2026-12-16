export const broker = 'wss://broker.emqx.io:8084/mqtt'
export const topic = 'jaldrishti/demo/2316d346bcf644a993dc/readings'
export const channels = ['Q0', 'P1', 'P2', 'P3']
export const historyLimit = 60
export const staleMs = 12000
const header = 'run,step,flow_lps,p1_m,p2_m,p3_m'

export const EXAMPLE_LABELS = {
  'example-normal': 'Normal supply (DT)',
  'example-refill': 'Tank refill (DT)',
  'example-spike': 'Demand spike (DT)',
  'example-gradual': 'Gradual leak · A4 (DT)',
  'example-sudden': 'Sudden leak · C4 (DT)',
  'example-offline': 'P2 offline · B4 leak (DT)',
  'example-leak-minor_service': 'Physical ref · 0.024 L/s',
  'example-leak-minor_joint': 'Physical ref · 0.025 L/s',
  'example-leak-moderate': 'Physical ref · 0.038 L/s',
  'example-leak-major': 'Physical ref · 0.114 L/s',
}

export function values(sample) {
  return sample ? [sample.flow_lps, ...sample.head_m] : [null, null, null, null]
}

export function displayReading(value, index) {
  return value == null ? 'Offline' : value.toFixed(2) + (index ? ' m' : ' L/s')
}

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
