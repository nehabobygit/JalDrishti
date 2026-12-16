import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { evaluatePredictions } from '../analyticsEngine.js'
import {
  extractCausalRunPrediction,
  generateCausalBlindPredictions,
  serializePredictionsCsv,
} from '../blindEvaluator.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '../../../..')

const ZONES = ['CTR', 'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']

function makeBaseline(steps = 13, flow = 1.2, pressure = 45.0) {
  return Array.from({ length: steps }, (_, step) => {
    const sensors = {}
    for (const z of ZONES) {
      sensors[`BLR-${z}-Q0`] = flow
      sensors[`BLR-${z}-P1`] = pressure
      sensors[`BLR-${z}-P2`] = pressure - 0.5
      sensors[`BLR-${z}-P3`] = pressure - 1.0
    }
    return { run: 'synthetic-healthy', step, sensors }
  })
}

test('Phase 6 mathematical unit fixtures: confusion matrix, zero-denominator, delay, volume MAE', () => {
  // Deterministic predictions & synthetic ground truth fixture (unit test only)
  const preds = [
    { run: 'fx-tp1', predicted_is_leak: true, predicted_status: 'Suspected leak', predicted_zone: 'S', first_detection_step: 6, estimated_loss_litres: 260 },
    { run: 'fx-tp2-rec', predicted_is_leak: true, predicted_status: 'Review needed', predicted_zone: 'W', first_detection_step: 8, estimated_loss_litres: 200 },
    { run: 'fx-fp', predicted_is_leak: true, predicted_status: 'Suspected leak', predicted_zone: 'N', first_detection_step: 5, estimated_loss_litres: 90 },
    { run: 'fx-fn', predicted_is_leak: false, predicted_status: 'Normal', predicted_zone: null, first_detection_step: null, estimated_loss_litres: null },
    { run: 'fx-tn', predicted_is_leak: false, predicted_status: 'Normal', predicted_zone: null, first_detection_step: null, estimated_loss_litres: null },
  ]
  const truth = [
    { run: 'fx-tp1', is_leak: true, actual_zone: 'S', leak_onset_step: 4, solver_leak_volume_l: 250 },
    { run: 'fx-tp2-rec', is_leak: true, actual_zone: 'E', leak_onset_step: 5, solver_leak_volume_l: 220 }, // wrong zone
    { run: 'fx-fp', is_leak: false, solver_leak_volume_l: 0 },
    { run: 'fx-fn', is_leak: true, actual_zone: 'CTR', leak_onset_step: 3, solver_leak_volume_l: 100 },
    { run: 'fx-tn', is_leak: false, solver_leak_volume_l: 0 },
  ]

  const m = evaluatePredictions(preds, truth)
  assert.deepEqual(m.confusionMatrix, { tp: 2, tn: 1, fp: 1, fn: 1 })
  assert.equal(m.accuracy, 0.6) // 3/5
  assert.equal(m.precision, 0.6667) // 2/3
  assert.equal(m.recall, 0.6667) // 2/3
  assert.equal(m.f1, 0.6667) // 4/6
  assert.equal(m.falsePositiveRate, 0.5) // 1/2
  assert.equal(m.specificity, 0.5) // 1/2
  assert.equal(m.falseNegativeRate, 0.3333) // 1/3
  assert.equal(m.zoneCorrect, 1) // S matched; W missed E
  assert.equal(m.zoneAccuracyPct, 50) // conditional: 1 / 2
  assert.equal(m.endToEndZoneRecallPct, 33.3) // end-to-end: 1 / 3
  assert.equal(m.medianDelayMin, 12.5) // [(6-4)*5=10, (8-5)*5=15] -> median 12.5 min (missed leak excluded)
  assert.equal(m.volumeMaeLitres, 15) // [|260-250|=10, |200-220|=20] -> 15 L

  // Zero-denominator handling: zero positives -> precision/f1 must be null, NOT 100%
  const allNegTruth = [{ run: 'n1', is_leak: false }, { run: 'n2', is_leak: false }]
  const allNegPreds = [
    { run: 'n1', predicted_is_leak: false, status: 'Normal' },
    { run: 'n2', predicted_is_leak: false, status: 'Normal' },
  ]
  const zeroDen = evaluatePredictions(allNegPreds, allNegTruth)
  assert.equal(zeroDen.accuracy, 1)
  assert.equal(zeroDen.precision, null)
  assert.equal(zeroDen.recall, null)
  assert.equal(zeroDen.f1, null)
  assert.equal(zeroDen.zoneAccuracyPct, null)
})

test('Phase 6 causal freezing: recovered incident preservation, confirmed delay vs early spike, missing nulls, no label leakage', () => {
  const baseline = makeBaseline(13)

  // Synthetic leak active steps 3..7 (+0.25 L/s in CTR) then recovers cleanly steps 8..12
  const recoveredLeakRun = baseline.map((row, st) => ({
    run: 'opaque_run_x1',
    step: st,
    sensors: {
      ...row.sensors,
      ...(st >= 3 && st <= 7 ? { 'BLR-CTR-Q0': row.sensors['BLR-CTR-Q0'] + 0.25 } : {}),
    },
  }))

  const { summary, stepPredictions } = extractCausalRunPrediction(recoveredLeakRun, { reference: baseline })
  assert.equal(stepPredictions.length, 13)
  assert.equal(summary.predicted_status, 'Review needed')
  assert.equal(summary.predicted_is_leak, true, 'Recovered leak must remain predicted_is_leak: true despite Review needed final status')
  assert.equal(summary.predicted_scenario, 'leak')
  assert.equal(summary.predicted_zone, 'CTR')
  assert.equal(summary.first_abnormal_step, 3)
  assert.ok(summary.first_detection_step >= 5 && summary.first_detection_step > summary.first_abnormal_step, 'Detection step must reflect confirmed alarm, not first Z > k')
  assert.equal(summary.estimated_loss_litres, 375)
  assert.equal(summary.estimated_duration_seconds, 1500)
  assert.equal(summary.recovery_status, 'recovered')

  // No ground-truth / run-ID dependence + duplicate step guard
  const renamed = recoveredLeakRun.map(r => ({ ...r, run: 'normal_control_renamed' }))
  const renamedOut = extractCausalRunPrediction(renamed, { reference: baseline })
  assert.equal(renamedOut.summary.predicted_is_leak, summary.predicted_is_leak)
  assert.equal(renamedOut.summary.first_detection_step, summary.first_detection_step)
  assert.equal(renamedOut.summary.estimated_loss_litres, summary.estimated_loss_litres)

  assert.throws(
    () => generateCausalBlindPredictions([...recoveredLeakRun, recoveredLeakRun[4]], { reference: baseline }),
    /Duplicate step/
  )

  const csvText = serializePredictionsCsv([summary])
  assert.match(csvText, /^run,predicted_status,predicted_is_leak/)
  assert.match(csvText, /opaque_run_x1,Review needed,true,leak,CTR/)
})

test('Phase 6 frozen artifacts: manifest SHA-256 integrity and 13-run dimensions verified', () => {
  const evalDir = path.join(REPO_ROOT, 'analytics/evaluation/phase2-d82affa03f950fc8')
  const manifest = JSON.parse(fs.readFileSync(path.join(evalDir, 'prediction_manifest.json'), 'utf8'))
  assert.equal(manifest.bundle_id, 'citywide-200ccc4e9834')
  assert.equal(manifest.blind_dataset_id, 'phase2-d82affa03f950fc8')
  assert.equal(manifest.verified_dimensions.runCount, 13)
  assert.equal(manifest.verified_dimensions.observationCount, 169)
  assert.equal(manifest.verified_dimensions.channelCount, 36)
  assert.equal(manifest.sampling_interval_seconds, 300)
  assert.equal(manifest.ground_truth_status, 'PENDING_EXTERNAL_OFFLINE_SCORING')

  for (const [key, filename] of Object.entries(manifest.output_files)) {
    const actualHash = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(evalDir, filename)))
      .digest('hex')
    assert.equal(actualHash, manifest.output_hashes[key], `SHA-256 mismatch for ${filename}`)
  }

  const preds = JSON.parse(fs.readFileSync(path.join(evalDir, 'frozen_predictions.json'), 'utf8'))
  assert.equal(preds.length, 13)
  assert.equal(new Set(preds.map(p => p.run)).size, 13)
  const stepPreds = JSON.parse(fs.readFileSync(path.join(evalDir, 'frozen_step_predictions.json'), 'utf8'))
  assert.equal(stepPreds.length, 169)
})
