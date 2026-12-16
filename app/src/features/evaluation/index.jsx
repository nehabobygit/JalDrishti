import React, { useMemo, useState } from 'react'
import { ChartNoAxesCombined } from 'lucide-react'
import Panel from '../../ui/Panel'
import { analyzeTelemetryRun, evaluatePredictions } from '../analyticsEngine'
import { digitalTwin } from '../digitalTwinBundle'
import '../network/network.css'

export const title = 'Evaluation'
export const Icon = ChartNoAxesCombined

function parseEvalFile(text) {
  const trimmed = text.trim()
  if (!trimmed) throw Error('File is empty.')
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed)
    return Array.isArray(parsed) ? parsed : [parsed]
  }
  const lines = trimmed.split(/\r?\n/).filter(Boolean)
  if (lines.length < 2) throw Error('CSV must include a header and at least one row.')
  const headers = lines[0].split(',').map(h => h.trim())
  return lines.slice(1).map(line => {
    const cells = line.split(',').map(c => c.trim())
    return Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? '']))
  })
}

export default function Feature(props) {
  const [predictions, setPredictions] = useState(null)
  const [truth, setTruth] = useState(null)
  const [error, setError] = useState('')

  const metrics = useMemo(() => evaluatePredictions(predictions, truth), [predictions, truth])

  function freezeBlindPredictions() {
    if (!digitalTwin?.blindRunsById?.size) {
      setError('Digital Twin blind runs unavailable.')
      return
    }
    const generated = []
    for (const [run, rows] of digitalTwin.blindRunsById.entries()) {
      const result = analyzeTelemetryRun({
        history: rows,
        reference: digitalTwin.healthyBaseline,
        network: digitalTwin.network,
        digitalTwin,
      })
      const firstSuspected = result.stepDiagnostics.find(d => d.isLocalizedLeakCandidate)
      generated.push({
        run,
        status: result.status,
        zone: result.zone,
        candidate_id: result.candidateId,
        candidate_node: result.candidateNode,
        detect_step: result.status === 'Suspected leak' ? (firstSuspected?.step ?? null) : null,
        lossLitres: result.lossLitres ?? 0,
        affectedNodes: result.affectedNodes,
        priority: result.priority ?? 0,
      })
    }
    setPredictions(generated)
    setError('')
  }

  async function loadFile(event, setter) {
    const file = event.target.files?.[0]
    if (!file) return
    event.target.value = ''
    if (file.size > 1_000_000) {
      setError('Choose a file smaller than 1 MB.')
      return
    }
    try {
      const parsed = parseEvalFile(await file.text())
      setter(parsed)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not parse file.')
    }
  }

  const model = metrics
    ? {
        description: `Calculated from ${metrics.matchedRuns} matched run(s) against independent ground truth.`,
        rows: [
          ['Matched runs', `${metrics.matchedRuns} / ${metrics.totalTruthRuns}`],
          ['Hits / false alarms', `${metrics.hits} / ${metrics.falseAlarms}`],
          [
            'Zone accuracy',
            metrics.zoneAccuracyPct != null
              ? `${metrics.zoneAccuracyPct}% (${metrics.zoneCorrect}/${metrics.totalLeakRuns})`
              : 'Unavailable',
          ],
          [
            'Median detection delay',
            metrics.medianDelayMin != null ? `${metrics.medianDelayMin} min` : 'Unavailable',
          ],
          [
            'Volume MAE',
            metrics.volumeMaeLitres != null ? `${metrics.volumeMaeLitres} L` : 'Unavailable',
          ],
        ],
        actions: [],
      }
    : {
        description:
          'Awaiting independent ground truth and frozen predictions. Accuracy metrics are not fabricated when either input is missing.',
        rows: [
          ['Frozen predictions', predictions ? `${predictions.length} run(s) loaded` : 'Not loaded'],
          ['Independent truth', truth ? `${truth.length} run(s) loaded` : 'Not loaded'],
          ['Hits / false alarms', 'Pending'],
          ['Zone accuracy', 'Pending'],
          ['Median detection delay', 'Pending'],
          ['Volume MAE', 'Pending'],
        ],
        actions: [],
      }

  return (
    <>
      <Panel {...props} id="evaluation" model={model} />
      <div className="network-import">
        {digitalTwin?.blindRunsById?.size > 0 && (
          <button type="button" onClick={freezeBlindPredictions}>
            Freeze predictions for 12 blind runs
          </button>
        )}
        <label>
          Frozen predictions (JSON/CSV)
          <input type="file" accept=".json,.csv,application/json,text/csv" onChange={e => loadFile(e, setPredictions)} />
        </label>
        <label>
          Revealed ground truth (JSON/CSV)
          <input type="file" accept=".json,.csv,application/json,text/csv" onChange={e => loadFile(e, setTruth)} />
        </label>
        {(predictions || truth) && (
          <button
            onClick={() => {
              setPredictions(null)
              setTruth(null)
              setError('')
            }}
          >
            Clear evaluation data
          </button>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </>
  )
}
