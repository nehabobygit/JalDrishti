import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { DEFAULT_DETECTOR_CONFIG } from '../app/src/features/analyticsEngine.js'
import { buildDigitalTwinContext } from '../app/src/features/digitalTwinAdapter.js'
import {
  FREEZE_PREDICTION_SCHEMA_VERSION,
  generateCausalBlindPredictions,
  serializePredictionsCsv,
} from '../app/src/features/blindEvaluator.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')

const DEFAULT_BLIND_REL = 'digital_twin/validation/evaluation/phase2-d82affa03f950fc8/blind_runs.json'
const DEFAULT_BUNDLE_REL = 'digital_twin/output/citywide-200ccc4e9834'
const DEFAULT_OUT_REL = 'analytics/evaluation/phase2-d82affa03f950fc8'

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function sha256Rel(relPath) {
  return sha256Buffer(fs.readFileSync(path.join(REPO_ROOT, relPath)))
}

function getGitCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

function loadPublicCitywideTwin(bundleRel) {
  const r = f => fs.readFileSync(path.join(REPO_ROOT, bundleRel, f), 'utf8')
  const j = f => JSON.parse(r(f))
  return buildDigitalTwinContext({
    manifest: j('manifest.json'),
    validation: j('validation.json'),
    modelAssumptions: j('model_assumptions.json'),
    geography: j('geography.json'),
    boundaryGeojson: j('boundary.geojson'),
    networkGeojson: j('network.geojson'),
    roadCorridorsGeojson: j('road_corridors.geojson'),
    nodesCsv: r('nodes.csv'),
    pipesCsv: r('pipes.csv'),
    sensorsCsv: r('sensors.csv'),
    sensorCoverageCsv: r('sensor_coverage.csv'),
    healthyBaseline: j('healthy_baseline.json'),
    normalBaseline: j('normal_baseline.json'),
    exampleRuns: j('example_runs.json'),
    exampleScenariosCsv: r('example_scenarios.csv'),
    blindRuns: [], // Never consume built-in 12 blind runs for fresh 13-run evaluation
    pressureSignaturesCsv: r('pressure_signatures.csv'),
    leakSensorSensitivityCsv: r('leak_sensor_sensitivity.csv'),
    demandAllocationCsv: r('demand_allocation.csv'),
    healthyNodeHeadsCsv: r('healthy_node_heads.csv'),
    candidateNodeHeadsCsv: r('candidate_node_heads.csv'),
  })
}

function validateBlindObservations(rawObs, expectedSensors) {
  if (!Array.isArray(rawObs) || !rawObs.length) {
    throw new Error('Blind observation file must be a non-empty JSON array')
  }
  const byRun = new Map()
  const expectedSensorSet = new Set(expectedSensors)

  for (const row of rawObs) {
    if (!row || typeof row.run !== 'string' || !row.run.trim()) {
      throw new Error('Invalid observation row: missing opaque run string')
    }
    if (!Number.isSafeInteger(row.step) || row.step < 0) {
      throw new Error(`Invalid step in run ${row.run}`)
    }
    if (!row.sensors || typeof row.sensors !== 'object' || Array.isArray(row.sensors)) {
      throw new Error(`Missing sensors object in run ${row.run} step ${row.step}`)
    }
    const keys = Object.keys(row.sensors)
    if (keys.length !== expectedSensorSet.size || keys.some(k => !expectedSensorSet.has(k))) {
      throw new Error(`Sensor schema mismatch in run ${row.run} step ${row.step}`)
    }
    for (const [k, v] of Object.entries(row.sensors)) {
      if (v !== null && (typeof v !== 'number' || !Number.isFinite(v))) {
        throw new Error(`Invalid reading in ${row.run} step ${row.step} sensor ${k}`)
      }
    }
    if (!byRun.has(row.run)) byRun.set(row.run, [])
    byRun.get(row.run).push(row)
  }

  for (const [runId, rows] of byRun.entries()) {
    const steps = rows.map(r => r.step).sort((a, b) => a - b)
    for (let i = 0; i < steps.length; i++) {
      if (steps[i] !== i) {
        throw new Error(`Non-contiguous step sequence in blind run ${runId}`)
      }
    }
  }

  return {
    runCount: byRun.size,
    observationCount: rawObs.length,
    snapshotsPerRun: byRun.values().next().value.length,
    channelCount: expectedSensorSet.size,
  }
}

export function runFreezeCli(argv = process.argv.slice(2)) {
  let blindRel = DEFAULT_BLIND_REL
  let bundleRel = DEFAULT_BUNDLE_REL
  let outRel = DEFAULT_OUT_REL
  let baselineMode = 'normal'
  let detectorVersion = 'v2'
  let force = false

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--blind' && argv[i + 1]) blindRel = argv[++i]
    else if (a === '--bundle' && argv[i + 1]) bundleRel = argv[++i]
    else if (a === '--out' && argv[i + 1]) outRel = argv[++i]
    else if (a === '--baseline' && argv[i + 1]) baselineMode = argv[++i]
    else if (a === '--version' && argv[i + 1]) detectorVersion = argv[++i]
    else if (a === '--force') force = true
  }

  if (baselineMode !== 'normal' && baselineMode !== 'healthy') {
    throw new Error(`Unsupported --baseline ${baselineMode}; expected 'normal' or 'healthy'`)
  }

  const outDir = path.resolve(REPO_ROOT, outRel)
  const manifestPath = path.join(outDir, 'prediction_manifest.json')
  if (fs.existsSync(manifestPath) && !force) {
    throw new Error(
      `Refusing to overwrite existing frozen evaluation manifest at ${outRel}/prediction_manifest.json. Pass --force explicitly to regenerate.`
    )
  }

  const twin = loadPublicCitywideTwin(bundleRel)
  const referenceBaseline =
    baselineMode === 'normal' && Array.isArray(twin.normalBaseline) && twin.normalBaseline.length
      ? twin.normalBaseline
      : twin.healthyBaseline
  const baselineFile =
    baselineMode === 'normal' && Array.isArray(twin.normalBaseline) && twin.normalBaseline.length
      ? 'normal_baseline.json'
      : 'healthy_baseline.json'
  const blindBytes = fs.readFileSync(path.join(REPO_ROOT, blindRel))
  const rawBlindObs = JSON.parse(blindBytes.toString('utf8'))
  const dims = validateBlindObservations(rawBlindObs, Object.keys(twin.manifest.sensors))

  const combined = generateCausalBlindPredictions(rawBlindObs, {
    reference: referenceBaseline,
    network: twin.network,
    digitalTwin: twin,
    detectorConfig: DEFAULT_DETECTOR_CONFIG,
    mode: 'combined',
  })

  const flowOnly = generateCausalBlindPredictions(rawBlindObs, {
    reference: referenceBaseline,
    network: twin.network,
    digitalTwin: twin,
    detectorConfig: DEFAULT_DETECTOR_CONFIG,
    mode: 'flow_only',
  })

  fs.mkdirSync(outDir, { recursive: true })

  const predJsonStr = JSON.stringify(combined.predictions, null, 2) + '\n'
  const predCsvStr = serializePredictionsCsv(combined.predictions)
  const stepJsonStr = JSON.stringify(combined.stepPredictions, null, 2) + '\n'
  const flowOnlyJsonStr = JSON.stringify(flowOnly.predictions, null, 2) + '\n'

  fs.writeFileSync(path.join(outDir, 'frozen_predictions.json'), predJsonStr, 'utf8')
  fs.writeFileSync(path.join(outDir, 'frozen_predictions.csv'), predCsvStr, 'utf8')
  fs.writeFileSync(path.join(outDir, 'frozen_step_predictions.json'), stepJsonStr, 'utf8')
  fs.writeFileSync(path.join(outDir, 'frozen_predictions_flow_only.json'), flowOnlyJsonStr, 'utf8')

  const summarizeCounts = preds => ({
    total_runs: preds.length,
    predicted_leaks: preds.filter(p => p.predicted_is_leak).length,
    final_status_normal: preds.filter(p => p.predicted_status === 'Normal').length,
    final_status_review_needed: preds.filter(p => p.predicted_status === 'Review needed').length,
    final_status_suspected_leak: preds.filter(p => p.predicted_status === 'Suspected leak').length,
    final_status_insufficient_evidence: preds.filter(
      p => p.predicted_status === 'Insufficient evidence' || p.predicted_status === 'Insufficient data'
    ).length,
    sensor_outages_flagged: preds.filter(p => p.missing_sensor_count > 0).length,
  })

  const blindDatasetId = path.basename(path.dirname(blindRel))
  const manifest = {
    schema_version: FREEZE_PREDICTION_SCHEMA_VERSION,
    detector_version: detectorVersion,
    evaluation_timestamp_utc: new Date().toISOString(),
    git_commit_hash: getGitCommit(),
    bundle_id: twin.bundle,
    blind_dataset_id: blindDatasetId,
    blind_observations_path: blindRel.replaceAll('\\', '/'),
    hydraulic_bundle_path: bundleRel.replaceAll('\\', '/'),
    baseline_reference_file: baselineFile,
    sampling_interval_seconds: twin.manifest.sample_seconds,
    terminal_step: Math.max(...twin.manifest.steps),
    completed_intervals_per_run: dims.snapshotsPerRun - 1,
    verified_dimensions: dims,
    detector_config: DEFAULT_DETECTOR_CONFIG,
    input_hashes: {
      blind_runs_json: sha256Buffer(blindBytes),
      healthy_baseline_json: sha256Rel(`${bundleRel}/healthy_baseline.json`),
      normal_baseline_json: sha256Rel(`${bundleRel}/normal_baseline.json`),
      pressure_signatures_csv: sha256Rel(`${bundleRel}/pressure_signatures.csv`),
      healthy_node_heads_csv: sha256Rel(`${bundleRel}/healthy_node_heads.csv`),
      candidate_node_heads_csv: sha256Rel(`${bundleRel}/candidate_node_heads.csv`),
      model_assumptions_json: sha256Rel(`${bundleRel}/model_assumptions.json`),
      bwssb_summary_json: sha256Rel('data/processed/bwssb_summary.json'),
      leakage_reference_json: sha256Rel('data/processed/leakage_reference.json'),
      analytics_engine_js: sha256Rel('app/src/features/analyticsEngine.js'),
      digital_twin_adapter_js: sha256Rel('app/src/features/digitalTwinAdapter.js'),
      blind_evaluator_js: sha256Rel('app/src/features/blindEvaluator.js'),
    },
    output_files: {
      frozen_predictions_json: 'frozen_predictions.json',
      frozen_predictions_csv: 'frozen_predictions.csv',
      frozen_step_predictions_json: 'frozen_step_predictions.json',
      frozen_predictions_flow_only_json: 'frozen_predictions_flow_only.json',
    },
    output_hashes: {
      frozen_predictions_json: sha256Buffer(Buffer.from(predJsonStr, 'utf8')),
      frozen_predictions_csv: sha256Buffer(Buffer.from(predCsvStr, 'utf8')),
      frozen_step_predictions_json: sha256Buffer(Buffer.from(stepJsonStr, 'utf8')),
      frozen_predictions_flow_only_json: sha256Buffer(Buffer.from(flowOnlyJsonStr, 'utf8')),
    },
    summary_counts: summarizeCounts(combined.predictions),
    flow_only_summary_counts: summarizeCounts(flowOnly.predictions),
    ground_truth_status: 'PENDING_EXTERNAL_OFFLINE_SCORING',
  }

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  return manifest
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = runFreezeCli()
  console.log(
    JSON.stringify(
      {
        bundle_id: manifest.bundle_id,
        blind_dataset_id: manifest.blind_dataset_id,
        dims: manifest.verified_dimensions,
        summary_counts: manifest.summary_counts,
        flow_only_summary_counts: manifest.flow_only_summary_counts,
        output_hashes: manifest.output_hashes,
      },
      null,
      2
    )
  )
}
