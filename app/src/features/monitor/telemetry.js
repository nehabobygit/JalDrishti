import { digitalTwin } from '../digitalTwinBundle'
import { formatExampleLabel } from './telemetryCore'

export * from './telemetryCore'

export const twinHealthyBaseline = digitalTwin?.healthyBaseline ?? []

export const twinRuns = new Map([
  ...(digitalTwin?.exampleRunsById?.entries() ?? []),
  ...(digitalTwin?.blindRunsById?.entries() ?? []),
])

export const scenarioOptions = [...(digitalTwin?.exampleRunsById?.keys() ?? [])].map(id => [
  id,
  formatExampleLabel(id, digitalTwin?.scenarioMeta?.get(id), digitalTwin?.zones),
])

export const blindScenarioOptions = [...(digitalTwin?.blindRunsById?.keys() ?? [])].map((id, idx) => [
  id,
  `Blind run ${idx + 1} (${id.slice(0, 8)}…)`,
])
