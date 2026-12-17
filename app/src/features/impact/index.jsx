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
  const thresholdM = analysis?.serviceThresholdM ?? 12

  const affectedDisplay = (() => {
    if (analysis?.impactRange && analysis.impactRange.minAffectedNodes != null) {
      const r = analysis.impactRange
      if (r.minAffectedNodes === 0 && r.maxAffectedNodes === 0) {
        return `No junctions below ${thresholdM} m threshold`
      }
      const rangeText =
        r.minAffectedNodes === r.maxAffectedNodes
          ? `${r.minAffectedNodes} below ${thresholdM} m`
          : `${r.minAffectedNodes}–${r.maxAffectedNodes} below ${thresholdM} m`
      return `${rangeText} (across ${r.candidatesEvaluated.length} candidates)`
    }
    if (analysis?.affectedNodes == null) {
      return analysis?.impactSource === 'unavailable_incomplete_node_heads'
        ? 'Unavailable (incomplete node heads)'
        : 'Unavailable'
    }
    if (analysis.affectedNodes === 0) {
      return `No junctions below ${thresholdM} m threshold`
    }
    if (analysis.impactSource === 'wntr_node_heads') {
      const ids = analysis.affectedNodeIds?.length ? ` (${analysis.affectedNodeIds.join(', ')})` : ''
      return `${analysis.affectedNodes} below ${thresholdM} m${ids}`
    }
    return `${analysis.affectedNodes} (Zone ${analysis.zone} nodes)`
  })()

  const lossSummary = analysis?.lossLitres != null
    ? `${analysis.lossLitres} L`
    : '0 L (no suspected leak)'

  const minHeadDisplay = analysis?.minCandidateHeadM != null
    ? `${analysis.minCandidateHeadM.toFixed(2)} m`
    : 'Unavailable'

  const liveModel = analysis
    ? {
        description:
          analysis.lossLitres != null
            ? 'Estimated unexplained water volume and downstream pressure impact for the active suspected leak.'
            : 'No suspected leak water loss accumulated for the active run.',
        rows: [
          ['Estimated unexplained loss', lossSummary],
          [
            'Indicative financial cost',
            analysis.financialImpactInr != null
              ? `₹${analysis.financialImpactInr.toFixed(2)} INR`
              : 'Unavailable',
          ],
          ['Affected junctions', affectedDisplay],
          ['Minimum pressure head', minHeadDisplay],
          ['Service pressure threshold', `${thresholdM} m`],
        ],
        actions: [],
      }
    : {
        description: 'Service impact unavailable until telemetry and healthy baseline are connected.',
        rows: [['Status', 'Unavailable']],
        actions: [],
      }

  const nrwDetail = bwssb.nrwPct != null && bwssb.unaccountedGapMl != null
    ? `${bwssb.nrwPct.toFixed(2)}% NRW (${bwssb.unaccountedGapMl.toLocaleString()} ML unaccounted of ${bwssb.totalWaterReceiptsMl?.toLocaleString() ?? '—'} ML total receipts)`
    : 'Unavailable'

  return (
    <>
      <Panel {...props} id="impact" model={liveModel} />
      {analysis && (
        <details>
          <summary>Technical details &amp; historical context</summary>
          <div className="row"><span>Integration intervals</span><strong>{intervals} × {stepSec} s ({analysis.dataCoveragePct != null ? `${analysis.dataCoveragePct}% cov` : '—'})</strong></div>
          <div className="row"><span>Missing intervals</span><strong>{missingIntervals}</strong></div>
          <div className="row"><span>Max pressure deficit</span><strong>{analysis.maxPressureDeficitM != null ? `${analysis.maxPressureDeficitM.toFixed(3)} m` : 'Unavailable'}</strong></div>
          <div className="row"><span>Reference tariff</span><strong>{bwssb.avgCostPerKlInr != null ? `${bwssb.avgCostPerKlInr} INR/kL (BWSSB avg)` : 'Unavailable'}</strong></div>
          <div className="row"><span>City-wide BWSSB NRW</span><strong>{nrwDetail}</strong></div>
          <p style={{ marginTop: 8 }}>
            Water loss integrates positive feeder excess (max(0, observed − expected) × {stepSec} s) across valid leak intervals. Cost equivalent = (Litres / 1,000) × {bwssb.avgCostPerKlInr ?? '—'} INR/kL (indicative reference only).{' '}
            {analysis?.lossEstimatorNote ? `${analysis.lossEstimatorNote} ` : ''}
            {bwssb.nrwDisclaimer}
          </p>
        </details>
      )}
    </>
  )
}
