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
      scoringWindowLossLitres: finiteOrNull(item.scoringWindowLossLitres),
      financialImpactInr: finiteOrNull(item.financialImpactInr),
      affectedNodes,
      affectedNodeIds: Array.isArray(item.affectedNodeIds) ? item.affectedNodeIds : [],
      priority,
      rank: finiteOrNull(item.rank),
      impactAvailable: Boolean(item.impactAvailable),
      impactStatus: typeof item.impactStatus === 'string' ? item.impactStatus : 'unknown_unavailable',
      impactExplanation: typeof item.impactExplanation === 'string' ? item.impactExplanation : '',
      minCandidateHeadM: typeof item.minCandidateHeadM === 'number' ? item.minCandidateHeadM : null,
      maxPressureDeficitM: typeof item.maxPressureDeficitM === 'number' ? item.maxPressureDeficitM : null,
      pressureCoveragePct: finiteOrNull(item.pressureCoveragePct),
      validFlowIntervals: finiteOrNull(item.validFlowIntervals),
      missingFlowIntervals: finiteOrNull(item.missingFlowIntervals),
      observedDurationSec: finiteOrNull(item.observedDurationSec),
      dataCoveragePct: finiteOrNull(item.dataCoveragePct),
      isDeferred: Boolean(item.isDeferred),
      queueCategory: typeof item.queueCategory === 'string' ? item.queueCategory : 'comparable',
      dataCompleteness: typeof item.dataCompleteness === 'string' ? item.dataCompleteness : 'unknown',
      zeroImpactDrivenByVolume: Boolean(item.zeroImpactDrivenByVolume),
      priorityNote: typeof item.priorityNote === 'string' ? item.priorityNote : '',
      localisationState: typeof item.localisationState === 'string' ? item.localisationState : null,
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
    rawLossLitres: finiteOrNull(result.rawLossLitres),
    scoringWindowLossLitres: finiteOrNull(result.scoringWindowLossLitres),
    validFlowIntervals: finiteOrNull(result.validFlowIntervals) ?? 0,
    missingFlowIntervals: finiteOrNull(result.missingFlowIntervals) ?? 0,
    flowGapSteps: Array.isArray(result.flowGapSteps) ? result.flowGapSteps : [],
    observedDurationSec: finiteOrNull(result.observedDurationSec) ?? 0,
    dataCoveragePct: finiteOrNull(result.dataCoveragePct),
    stepSeconds: finiteOrNull(result.stepSeconds),
    terminalStep: finiteOrNull(result.terminalStep),
    lossEstimatorNote: typeof result.lossEstimatorNote === 'string' ? result.lossEstimatorNote : null,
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
    impactAvailable: Boolean(result.impactAvailable),
    impactStatus: typeof result.impactStatus === 'string' ? result.impactStatus : 'unknown_unavailable',
    impactExplanation: typeof result.impactExplanation === 'string' ? result.impactExplanation : '',
    minHealthyHeadM: typeof result.minHealthyHeadM === 'number' ? result.minHealthyHeadM : null,
    minCandidateHeadM: typeof result.minCandidateHeadM === 'number' ? result.minCandidateHeadM : null,
    maxPressureDeficitM: typeof result.maxPressureDeficitM === 'number' ? result.maxPressureDeficitM : null,
    pressureGapSteps: Array.isArray(result.pressureGapSteps) ? result.pressureGapSteps : [],
    pressureCoveragePct: finiteOrNull(result.pressureCoveragePct),
    validServiceIntervals: finiteOrNull(result.validServiceIntervals) ?? 0,
    impactRange: result.impactRange ?? null,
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
