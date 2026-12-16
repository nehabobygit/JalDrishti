import React from 'react'
import { Droplets } from 'lucide-react'
import Panel from '../../ui/Panel'
import { referenceData } from '../referenceData'

export const title = 'Service impact'
export const Icon = Droplets

export default function Feature({ analysis, ...props }) {
  const { bwssb } = referenceData
  const intervals = analysis?.persistence?.suspectedIntervalCount ?? 0

  const affectedDisplay = (() => {
    if (analysis?.affectedNodes == null) {
      return analysis?.impactSource === 'unavailable_citywide_node_heads'
        ? 'Unavailable (citywide node heads not exported)'
        : 'Unavailable'
    }
    if (analysis.impactSource === 'wntr_node_heads') {
      const ids = analysis.affectedNodeIds?.length ? ` (${analysis.affectedNodeIds.join(', ')})` : ''
      return `${analysis.affectedNodes} below ${analysis.serviceThresholdM} m${ids}`
    }
    return `${analysis.affectedNodes} (Zone ${analysis.zone} nodes)`
  })()

  const liveModel = analysis
    ? {
        description:
          analysis.status === 'Suspected leak' && analysis.lossLitres != null
            ? `Dynamic unexplained volume across ${intervals} suspected 5-min step(s) (300 s/step). Cost uses BWSSB reference (${bwssb.avgCostPerKlInr} INR/kL).`
            : 'No suspected leak water loss accumulated for the active run.',
        rows: [
          [
            'Estimated water loss',
            analysis.lossLitres != null ? `${analysis.lossLitres} L` : '0 L (no suspected leak)',
          ],
          [
            'Estimated cost equiv.',
            analysis.financialImpactInr != null
              ? `₹${analysis.financialImpactInr.toFixed(2)} INR`
              : 'Unavailable',
          ],
          ['Reference tariff', `${bwssb.avgCostPerKlInr ?? '—'} INR/kL (BWSSB avg)`],
          ['Affected nodes', affectedDisplay],
          ['Missing intervals', String(analysis.missingIntervalCount ?? 0)],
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
          ? `${analysis.financialLabel} (${bwssb.avgCostPerKlInr} INR/kL).`
          : 'Financial cost equivalent uses historical BWSSB average water cost (28 INR/kL).'}
        {' '}
        {bwssb.nrwDisclaimer}
      </p>
    </>
  )
}
