import csv from './healthy_baseline.csv?raw'
import { parseReplay } from './telemetryCore'

// Nominal demo setpoints, not measurements from the connected board.
export const espReference = parseReplay(csv)
export const espDemo = espReference.slice(0, 12).map(({ step }) => ({
  run: 'espDemo', step,
  flow_lps: step < 5 ? 10 : 15,
  head_m: step < 5 ? [30, 30, 30] : [29, 20, 28],
}))
export const espTiming = { manifest: { sample_seconds: 2 } }
