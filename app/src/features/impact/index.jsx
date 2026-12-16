import React from 'react'
import { Droplets } from 'lucide-react'
import Panel from '../../ui/Panel'
import { referenceData } from '../referenceData'

export const title = 'Service impact'
export const Icon = Droplets

export default function Feature({ analysis, ...props }) {
  const { bwssb } = referenceData
  const intervals = analysis?.validFlowIntervals || analysis?.persistence?.suspectedIntervalCount || 0
  const missingIntervals = (analysis?.missingFlowIntervals ?? 0) + (analysis?.missingIntervalCount ?? 0)
  const stepSec = analysis?.stepSeconds ?? 300

  const affectedDisplay = (() => {
    if (analysis?.impactRange && analysis.impactRange.minAffectedNodes != null) {
      const r = analysis.impactRange
      const rangeText =
        r.minAffectedNodes === r.maxAffectedNodes
          ? `${r.minAffectedNodes} below ${analysis.serviceThresholdM} m`
          : `${r.minAffectedNodes}–${r.maxAffectedNodes} below ${analysis.serviceThresholdM} m`
      return `${rangeText} (uncertain range across ${r.candidatesEvaluated.length} candidates)`
    }
    if (analysis?.affectedNodes == null) {
      return analysis?.impactStatus === 'unknown_unavailable'
        ? analysis?.impactSource === 'unavailable_incomplete_node_heads'
          ? 'Unknown (incomplete candidate node heads)'
          : 'Unavailable'
        : 'Unavailable'
    }
    if (analysis.impactSource === 'wntr_node_heads') {
      const ids = analysis.affectedNodeIds?.length ? ` (${analysis.affectedNodeIds.join(', ')})` : ''
      const gapNote = analysis.pressureGapSteps?.length ? ` · ${analysis.pressureGapSteps.length} pressure gap(s)` : ''
      return `${analysis.affectedNodes} below ${analysis.serviceThresholdM} m${ids}${gapNote}`
    }
    return `${analysis.affectedNodes} (Zone ${analysis.zone} nodes)`
  })()

  const headSummary = (() => {
    if (analysis?.maxPressureDeficitM == null && analysis?.minCandidateHeadM == null) {
      return 'Unavailable'
    }
    const minStr = analysis.minCandidateHeadM != null ? `min ${analysis.minCandidateHeadM.toFixed(2)} m` : ''
    const defStr = analysis.maxPressureDeficitM != null ? `max deficit ${analysis.maxPressureDeficitM.toFixed(3)} m` : ''
    return [minStr, defStr].filter(Boolean).join(' · ')
  })()

  const lossSummary =
    analysis?.lossLitres != null
      ? `${analysis.lossLitres} L (${intervals} interval${intervals === 1 ? '' : 's'} × ${stepSec} s${
          analysis.dataCoveragePct != null ? `, ${analysis.dataCoveragePct}% cov` : ''
        })`
      : '0 L (no suspected leak)'

  const liveModel = analysis
    ? {
        description:
          analysis.lossLitres != null
            ? analysis.impactExplanation ||
              `Estimated unexplained feeder water loss across ${intervals} valid interval(s) (${stepSec} s/step).`
            : 'No suspected leak water loss accumulated for the active run.',
        rows: [
          ['Estimated unexplained loss', lossSummary],
          [
            'Indicative cost equiv.',
            analysis.financialImpactInr != null
              ? `₹${analysis.financialImpactInr.toFixed(2)} INR`
              : 'Unavailable',
          ],
          ['Reference tariff', bwssb.avgCostPerKlInr != null ? `${bwssb.avgCostPerKlInr} INR/kL (BWSSB avg)` : 'Unavailable'],
          ['Affected junctions', affectedDisplay],
          ['Service threshold', `${analysis.serviceThresholdM ?? 12} m (${analysis.impactAvailable ? (analysis.pressureCoveragePct != null ? `${analysis.pressureCoveragePct}% head cov` : 'Active') : 'Unknown / unavailable'})`],
          ['Min head / max deficit', headSummary],
          ['Missing intervals', `${missingIntervals}${analysis.flowGapSteps?.length ? ` (steps ${analysis.flowGapSteps.join(', ')})` : ''}`],
          ['Impact availability', analysis.impactStatus?.replaceAll('_', ' ') ?? 'unavailable'],
          [
            'City-wide BWSSB NRW',
            bwssb.nrwPct != null
              ? `${bwssb.nrwPct.toFixed(2)}% (${bwssb.totalWaterReceiptsMl?.toLocaleString()} ML)`
              : 'Unavailable',
          ],
        ],
        actions: [],
      }
    : {
        description: 'Service impact unavailable until telemetry and healthy baseline are connected.',
        rows: [['Status', 'Unavailable']],
        actions: [],
      }

  return (
    <>
      <Panel {...props} id="impact" model={liveModel} />
      <p style={{ marginTop: 8 }}>
        {analysis?.financialLabel
          ? `${analysis.financialLabel} (${bwssb.avgCostPerKlInr ?? '—'} INR/kL; indicative estimate only, not guaranteed billing savings).`
          : 'Indicative financial estimate based on historical BWSSB average water cost (not actual marginal pumping cost or guaranteed revenue savings).'}
        {' '}
        {analysis?.lossEstimatorNote ? `${analysis.lossEstimatorNote} ` : ''}
        {bwssb.nrwDisclaimer}
      </p>
    </>
  )
}
