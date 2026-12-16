const statuses = new Set(['Normal', 'Suspected leak', 'Review needed', 'Insufficient data'])
const zones = new Set(['A', 'B', 'C'])

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function normalizeAnalysis(result) {
  if (!result || typeof result !== 'object' || !statuses.has(result.status)) return null
  const zone = result.zone ?? result.predicted_zone ?? null
  const alternative = result.alternative ?? result.alternative_zone ?? null
  if ((zone !== null && !zones.has(zone)) || (alternative !== null && !zones.has(alternative))) return null

  const incidents = Array.isArray(result.incidents) ? result.incidents.flatMap(item => {
    if (!item || !zones.has(item.zone)) return []
    const lossLitres = finiteOrNull(item.lossLitres ?? item.estimated_loss_litres)
    const affectedNodes = finiteOrNull(item.affectedNodes ?? item.affected_nodes)
    const priority = finiteOrNull(item.priority ?? item.priority_score)
    if (lossLitres === null || affectedNodes === null || priority === null) return []
    return [{ zone: item.zone, lossLitres, affectedNodes, priority, reason: String(item.reason || '') }]
  }) : []

  return {
    status: result.status,
    zone,
    alternative,
    confidence: finiteOrNull(result.confidence),
    lossLitres: finiteOrNull(result.lossLitres ?? result.estimated_loss_litres),
    affectedNodes: finiteOrNull(result.affectedNodes ?? result.affected_nodes),
    priority: finiteOrNull(result.priority ?? result.priority_score),
    reason: typeof result.reason === 'string' ? result.reason : '',
    incidents,
  }
}
