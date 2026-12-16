import { compareToHistoricalLeakage, estimateFinancialImpactInr, referenceData } from './referenceData.js'

const statuses = new Set(['Normal', 'Suspected leak', 'Review needed', 'Insufficient data', 'Insufficient evidence'])

function isValidZone(zone) {
  return typeof zone === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/.test(zone)
}

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function normalizeAnalysis(result) {
  if (!result || typeof result !== 'object' || !statuses.has(result.status)) return null
  const zone = result.zone ?? result.predicted_zone ?? null
  const alternative = result.alternative ?? result.alternative_zone ?? null
  if ((zone !== null && !isValidZone(zone)) || (alternative !== null && !isValidZone(alternative))) return null

  const lossLitres = finiteOrNull(result.lossLitres ?? result.estimated_loss_litres)
  const financial =
    finiteOrNull(result.financialImpactInr) ??
    (lossLitres !== null ? estimateFinancialImpactInr(lossLitres, referenceData)?.costInr ?? null : null)

  const excessFlowLps =
    finiteOrNull(result.latestResiduals?.flowResidualLps) ??
    finiteOrNull(result.excessFlowLps)
  const historicalComparison =
    result.historicalComparison ??
    (result.status !== 'Normal' && excessFlowLps !== null && excessFlowLps > 0
      ? compareToHistoricalLeakage(excessFlowLps, referenceData)
      : null)

  const incidents = Array.isArray(result.incidents) ? result.incidents.flatMap(item => {
    if (!item || !isValidZone(item.zone)) return []
    const itemLoss = finiteOrNull(item.lossLitres ?? item.estimated_loss_litres)
    const affectedNodes = finiteOrNull(item.affectedNodes ?? item.affected_nodes)
    const priority = finiteOrNull(item.priority ?? item.priority_score)
    if (itemLoss === null || priority === null) return []
    return [{
      run: typeof item.run === 'string' ? item.run : undefined,
      zone: item.zone,
      status: typeof item.status === 'string' ? item.status : 'active',
      internalState: typeof item.internalState === 'string' ? item.internalState : null,
      firstAbnormalStep: typeof item.firstAbnormalStep === 'number' ? item.firstAbnormalStep : null,
      firstDetectionStep: typeof item.firstDetectionStep === 'number' ? item.firstDetectionStep : null,
      estimatedOnsetStep: typeof item.estimatedOnsetStep === 'number' ? item.estimatedOnsetStep : null,
      lastAbnormalStep: typeof item.lastAbnormalStep === 'number' ? item.lastAbnormalStep : null,
      recoveryStep: typeof item.recoveryStep === 'number' ? item.recoveryStep : null,
      peakCusum: typeof item.peakCusum === 'number' ? item.peakCusum : null,
      lossLitres: itemLoss,
      financialImpactInr: finiteOrNull(item.financialImpactInr),
      affectedNodes,
      priority,
      impactAvailable: Boolean(item.impactAvailable),
      reason: String(item.reason || ''),
    }]
  }) : []

  return {
    run: typeof result.run === 'string' ? result.run : null,
    status: result.status,
    zone,
    alternative,
    confidence: finiteOrNull(result.confidence),
    lossLitres,
    financialImpactInr: financial !== null ? Number(financial.toFixed(2)) : null,
    costPerKlInr: finiteOrNull(result.costPerKlInr) ?? referenceData.bwssb.avgCostPerKlInr,
    financialLabel:
      typeof result.financialLabel === 'string'
        ? result.financialLabel
        : financial !== null
          ? 'Estimated cost equivalent based on historical BWSSB reference statistics'
          : null,
    affectedNodes: finiteOrNull(result.affectedNodes ?? result.affected_nodes),
    affectedNodeIds: Array.isArray(result.affectedNodeIds) ? result.affectedNodeIds : [],
    impactSource: typeof result.impactSource === 'string' ? result.impactSource : 'unavailable',
    serviceThresholdM: finiteOrNull(result.serviceThresholdM) ?? 12,
    candidateId: typeof result.candidateId === 'string' ? result.candidateId : null,
    candidateNode: typeof result.candidateNode === 'string' ? result.candidateNode : null,
    signatureRmse: finiteOrNull(result.signatureRmse),
    priority: finiteOrNull(result.priority ?? result.priority_score),
    reason: typeof result.reason === 'string' ? result.reason : '',
    incidents,
    preservedIncidents: Array.isArray(result.preservedIncidents) ? result.preservedIncidents : [],
    temporalClassification: result.temporalClassification ?? null,
    recoveryStatus: typeof result.recoveryStatus === 'string' ? result.recoveryStatus : 'none',
    calibration: result.calibration ?? null,
    baselineAdjustment: result.baselineAdjustment ?? null,
    cusum: result.cusum ?? null,
    statisticalEvidence: result.statisticalEvidence ?? null,
    latestResiduals: result.latestResiduals ?? null,
    persistence: result.persistence ?? null,
    missingChannels: Array.isArray(result.missingChannels) ? result.missingChannels : [],
    missingIntervalCount: finiteOrNull(result.missingIntervalCount) ?? 0,
    duplicateCount: finiteOrNull(result.duplicateCount) ?? 0,
    invalidCount: finiteOrNull(result.invalidCount) ?? 0,
    localisationStatus: typeof result.localisationStatus === 'string' ? result.localisationStatus : (zone ? 'provisional' : 'unavailable'),
    localisationState: typeof result.localisationState === 'string' ? result.localisationState : (zone ? 'Probable zone' : 'Normal'),
    localisationReason: typeof result.localisationReason === 'string' ? result.localisationReason : '',
    localisationMarginM: finiteOrNull(result.localisationMarginM),
    localisationRelativeMargin: finiteOrNull(result.localisationRelativeMargin),
    bestDistance: finiteOrNull(result.bestDistance),
    secondZoneDistance: finiteOrNull(result.secondZoneDistance),
    healthyDistance: finiteOrNull(result.healthyDistance),
    dFlow: finiteOrNull(result.dFlow),
    dPressure: finiteOrNull(result.dPressure),
    dOverall: finiteOrNull(result.dOverall),
    usableSensorCount: finiteOrNull(result.usableSensorCount),
    missingObservedChannels: Array.isArray(result.missingObservedChannels) ? result.missingObservedChannels : [],
    junctionAmbiguous: Boolean(result.junctionAmbiguous),
    secondNodeInZone: result.secondNodeInZone ?? null,
    junctionMargin: finiteOrNull(result.junctionMargin),
    stepsAggregated: Array.isArray(result.stepsAggregated) ? result.stepsAggregated : [],
    zoneRankings: Array.isArray(result.zoneRankings) ? result.zoneRankings : [],
    historicalComparison,
  }
}
