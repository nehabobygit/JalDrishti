import bwssbSummary from '../../../data/processed/bwssb_summary.json' with { type: 'json' }
import leakageReference from '../../../data/processed/leakage_reference.json' with { type: 'json' }

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * Build a validated reference-data view from regenerated processed JSON files.
 * Zero numerical constants are hardcoded here; all figures originate from
 * data/processed/bwssb_summary.json and data/processed/leakage_reference.json.
 */
export function buildReferenceContext(summaryJson = bwssbSummary, leakageJson = leakageReference) {
  const cons = summaryJson?.calculated_metrics?.consumption ?? {}
  const infra = summaryJson?.calculated_metrics?.infrastructure ?? {}
  const domestic = (cons.category_distribution ?? []).find(
    row => row.consumption_type === 'Domestic'
  )

  const wntrRef = leakageJson?.wntr_digital_twin_reference ?? {}
  const physicalPriors = Array.isArray(wntrRef.physical_category_priors)
    ? wntrRef.physical_category_priors.filter(item => finiteNumber(item?.mean_l_per_s) !== null)
    : []
  const excludedCategories = Array.isArray(wntrRef.excluded_non_physical_categories)
    ? wntrRef.excluded_non_physical_categories
    : []

  const physicalRatesLps = physicalPriors.map(item => item.mean_l_per_s)
  const minPhysicalRateLps = physicalRatesLps.length ? Math.min(...physicalRatesLps) : null
  const maxPhysicalRateLps = physicalRatesLps.length ? Math.max(...physicalRatesLps) : null
  const physSubset = leakageJson?.calculated_metrics?.physical_leakage_subset ?? {}
  const allCombined = leakageJson?.calculated_metrics?.all_categories_combined ?? {}

  return {
    bwssb: {
      geographicScope: summaryJson?.metadata?.geographic_scope ?? 'BWSSB City-wide',
      isKengeriSpecific: Boolean(summaryJson?.metadata?.is_kengeri_specific),
      totalWaterReceiptsMl: finiteNumber(cons.total_water_received_ml),
      accountedConsumptionMl: finiteNumber(cons.total_accounted_consumption_ml),
      unaccountedGapMl: finiteNumber(cons.unaccounted_gap_ml),
      nrwPct: finiteNumber(cons.calculated_nrw_pct),
      domesticShareOfAccountedPct: finiteNumber(domestic?.consumption_share_of_accounted_pct),
      avgPerCapitaLpcd: finiteNumber(infra.avg_per_capita_consumption_lpcd),
      avgCostPerKlInr: finiteNumber(infra.avg_cost_of_water_rs_per_kl),
      pipeDiameterRangeMm: [
        finiteNumber(infra.pipe_diameter_min_mm),
        finiteNumber(infra.pipe_diameter_max_mm),
      ],
      nrwDisclaimer:
        summaryJson?.digital_twin_guidance?.explicit_constraints?.nrw_is_not_physical_leakage ??
        'Aggregate NRW includes commercial losses and unbilled supply, not physical leakage alone.',
    },
    leakage: {
      geographicScope: leakageJson?.metadata?.geographic_scope ?? 'BWSSB 4 sub-divisions',
      isKengeriSpecific: Boolean(leakageJson?.metadata?.is_kengeri_specific),
      physicalPriors,
      excludedCategories,
      physicalCategoryCount: physicalPriors.length,
      excludedCategoryCount: excludedCategories.length,
      minPhysicalRateLps,
      maxPhysicalRateLps,
      weightedMeanPhysicalLps: finiteNumber(physSubset.weighted_mean_by_measured_l_per_s),
      physicalMeasuredCases: finiteNumber(physSubset.physically_measured_cases),
      totalMeasuredCases: finiteNumber(allCombined.total_physically_measured_cases),
      totalRectifiedCases: finiteNumber(allCombined.total_rectified_cases),
      discrepancy3039vs3041: leakageJson?.discrepancy_3039_vs_3041 ?? null,
      constraints: wntrRef.hard_constraints ?? {},
    },
  }
}

export const referenceData = buildReferenceContext()

/**
 * Compare an estimated excess flow (L/s) against historical Bengaluru pure physical
 * leakage category-average bounds without inferring a specific pipe defect type.
 */
export function compareToHistoricalLeakage(excessFlowLps, ref = referenceData) {
  const minRate = ref?.leakage?.minPhysicalRateLps
  const maxRate = ref?.leakage?.maxPhysicalRateLps
  if (
    typeof excessFlowLps !== 'number' ||
    !Number.isFinite(excessFlowLps) ||
    excessFlowLps <= 0 ||
    minRate == null ||
    maxRate == null
  ) {
    return null
  }

  let band = 'within'
  if (excessFlowLps < minRate) band = 'below'
  else if (excessFlowLps > maxRate) band = 'above'

  const multipleOfWeightedMean =
    ref.leakage.weightedMeanPhysicalLps && ref.leakage.weightedMeanPhysicalLps > 0
      ? excessFlowLps / ref.leakage.weightedMeanPhysicalLps
      : null

  return {
    excessFlowLps,
    band,
    minPhysicalRateLps: minRate,
    maxPhysicalRateLps: maxRate,
    weightedMeanPhysicalLps: ref.leakage.weightedMeanPhysicalLps,
    multipleOfWeightedMean,
    excludedCommercialCategories: ref.leakage.excludedCategoryCount,
    label: 'Historical reference comparison (BWSSB 4 sub-divisions; not Kengeri)',
    note:
      'Compares aggregate excess flow against field-measured physical leakage category averages (' +
      minRate.toFixed(4) +
      '–' +
      maxRate.toFixed(4) +
      ' L/s, commercial categories excluded). Magnitude alone cannot identify a specific pipe defect type or act as a detection threshold.',
  }
}

/**
 * Compute estimated financial cost equivalent in INR from unexplained water loss (litres)
 * using the historical BWSSB average water cost (INR/kL).
 */
export function estimateFinancialImpactInr(lossLitres, ref = referenceData) {
  const costPerKl = ref?.bwssb?.avgCostPerKlInr
  if (
    typeof lossLitres !== 'number' ||
    !Number.isFinite(lossLitres) ||
    lossLitres < 0 ||
    costPerKl == null
  ) {
    return null
  }
  return {
    costInr: (lossLitres / 1000) * costPerKl,
    costPerKlInr: costPerKl,
    label: 'Estimated cost equivalent based on historical BWSSB reference statistics',
  }
}
